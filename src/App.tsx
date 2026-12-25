import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AddTrackModal } from './components/AddTrackModal';
import { ConnectModal } from './components/ConnectModal';
import { HeaderMenu } from './components/HeaderMenu';
import { RuleBuilder } from './components/RuleBuilder';
import { Sidebar, type Selection } from './components/Sidebar';
import { SyncLog } from './components/SyncLog';
import { TrackTable } from './components/TrackTable';
import {
  browserProvider, clearTokens, connectSpotify, getAccessToken, getSession, getSpotifyState, hasRejectedSession, hasSession, isStaticMode, logout, preferredClientId, startLogin,
  syncSpotifyLists, updateSpotifyLists,
  type SpotifyDefinition, type SpotifyState,
} from './lib/auth';
import { readCover, removeCover, uploadCovers, writeCover, type Cover } from './lib/cover';
import { addToDemoPlaylist, createDemoData, createDemoLibrary, createDemoProvider, type DemoLibrary } from './lib/demo';
import { describeCriteria } from './lib/labels';
import { expiredSession, rateLimited, rejectedClient, SpotifyError } from './lib/errors';
import { cooldownStore, spotifyFetch } from './lib/pacing';
import { createSpotifyProvider } from './lib/spotify';
import { load, save } from './lib/storage';
import { syncAll, type SyncHooks } from './lib/sync';
import { LIKED_ID, type ModeData, type PlaylistInfo, type SmartPlaylist, type Track } from './lib/types';

const POLL_MS = 30_000;
const LOG_LIMIT = 100;
const DEMO_LIBRARY_KEY = 'demo.library';

type Mode = 'demo' | 'spotify';
type SpotifyEdit = (lists: SmartPlaylist[]) => SpotifyDefinition[];

const readDemoLibrary = () => load<DemoLibrary>(DEMO_LIBRARY_KEY, createDemoLibrary);
const emptyData = (): ModeData => ({ smartPlaylists: [], log: [] });
const readData = (key: string) => load<ModeData>(key, key === 'data.demo' ? createDemoData : emptyData);

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));
const codeOf = (error: Error | null) => (error instanceof SpotifyError ? error.code : undefined);

export async function finishSpotifySave(
  sync: () => Promise<boolean> | undefined,
  isCurrentEditor: () => boolean,
  finish: () => void,
) {
  if (await sync() && isCurrentEditor()) finish();
}

export function OpenInSpotify({ targetId }: { targetId: string }) {
  return (
    <a className="btn" href={`https://open.spotify.com/playlist/${targetId}`} target="_blank" rel="noopener noreferrer">
      Abrir en Spotify
    </a>
  );
}

const waitLabel = (seconds: number) =>
  seconds < 120 ? `${seconds} s` : seconds < 7200 ? `${Math.ceil(seconds / 60)} min` : `${Math.ceil(seconds / 3600)} h`;

export default function App({ loginError }: { loginError: Error | null }) {
  const [mode, setMode] = useState<Mode>(() =>
    hasSession() && load('mode', () => 'demo') === 'spotify' ? 'spotify' : 'demo',
  );
  const [session, setSession] = useState(getSession);
  const [spotifyState, setSpotifyState] = useState<SpotifyState | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(loginError);
  const [sessionError, setSessionError] = useState<SpotifyError | null>(null);
  const [rateLimitUntil, setRateLimitUntil] = useState(0);
  const [countdown, setCountdown] = useState(0);
  const [partialLibrary, setPartialLibrary] = useState(false);
  const recovery = useRef({ expired: false, until: 0 });
  const [connecting, setConnecting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editor, setEditor] = useState<{ draft: SmartPlaylist | 'new' } | null>(null);
  const currentEditor = useRef(editor);
  const editing = editor?.draft ?? null;
  const [savingSpotify, setSavingSpotify] = useState(false);
  const savingEditor = useRef<typeof editor>(null);
  const setEditing = useCallback((draft: SmartPlaylist | 'new' | null) => {
    currentEditor.current = draft === null ? null : { draft };
    setEditor(currentEditor.current);
  }, []);
  const [selection, setSelection] = useState<Selection>({ kind: 'smart', id: 'sample-soda-80' });
  const [playlists, setPlaylists] = useState<PlaylistInfo[]>([]);
  const [shown, setShown] = useState<{ id: string; tracks: Track[] } | null>(null);
  const [revision, setRevision] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [lastRun, setLastRun] = useState<Date | null>(null);
  const noticeCode = codeOf(notice);
  const canRetryLogin = noticeCode === 'invalid_client' || noticeCode === 'auth_cancelled' || noticeCode === 'auth_state_mismatch';
  const [disconnecting, setDisconnecting] = useState(false);
  const spotifyGeneration = useRef(0);
  const spotifyWork = useRef<Promise<boolean> | null>(null);

  const spotify = useMemo(
    () => isStaticMode() ? browserProvider(session) : createSpotifyProvider(
      (forceRefresh, rejectedToken) => getAccessToken(forceRefresh, session, rejectedToken),
      spotifyFetch,
      () => { if (getSession() === session) clearTokens(); },
    ),
    [session],
  );
  const demo = useMemo(
    () => createDemoProvider(readDemoLibrary, (library) => save(DEMO_LIBRARY_KEY, library)),
    [],
  );
  const provider = mode === 'demo' ? demo : spotify;
  const user = spotifyState?.user;
  /** Smart playlists are stored per Spotify account; null until we know which one is signed in. */
  const dataKey = mode === 'demo' ? 'data.demo' : user ? `data.spotify.${user.id}` : null;
  const demoData = useMemo(() => (dataKey === 'data.demo' ? readData(dataKey) : emptyData()), [dataKey, revision]);
  const data = mode === 'demo' ? demoData : spotifyState ?? emptyData();
  const busy = syncing || (mode === 'spotify' && (spotifyState?.syncing ?? false));
  const refresh = () => setRevision((r) => r + 1);

  const updateData = useCallback((key: string, change: (data: ModeData) => ModeData) => {
    save(key, change(readData(key)));
    setRevision((r) => r + 1);
  }, []);

  const handleError = useCallback((error: unknown) => {
    if (error instanceof SpotifyError) {
      if (error.code === 'auth_expired' || error.code === 'invalid_client') {
        recovery.current = { expired: true, until: 0 };
        setRateLimitUntil(0);
        setSessionError(error);
        setError('');
        return;
      }
      if (recovery.current.expired) return;
      if (error.code === 'rate_limited') {
        const seconds = error.retryAfterSec ?? 30;
        const until = Math.max(recovery.current.until, Date.now() + seconds * 1000);
        recovery.current.until = until;
        setRateLimitUntil(until);
        setCountdown(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
        setError('');
        return;
      }
    }
    setError(asError(error).message);
  }, []);

  const syncSpotify = useCallback((force = false, edit?: SpotifyEdit, savingId?: string, resume = false) => {
    if (recovery.current.expired || (recovery.current.until && (!edit || savingId))) return;
    if (spotifyWork.current && !force && !edit && !resume) return;
    const generation = spotifyGeneration.current;
    const active = () => spotifyGeneration.current === generation;
    const work = (spotifyWork.current ?? Promise.resolve()).then(async () => {
      if (!active() || recovery.current.expired || (recovery.current.until && (!edit || savingId))) return false;
      setSyncing(true);
      try {
        const current = await connectSpotify(session);
        if (!active()) return false;
        if (current !== session) {
          if (spotifyWork.current === work) spotifyWork.current = null;
          setSession(current);
          return false;
        }
        let state = await getSpotifyState(session);
        if (!active()) return false;
        if (savingId && state.retryAfterSec) throw rateLimited(state.retryAfterSec);
        if (state.connected) {
          if (state.canImport) {
            const legacyKey = `data.spotify.${state.user.id}`;
            const legacy = readData(legacyKey).smartPlaylists;
            if (legacy.length) {
              state = await updateSpotifyLists(session, legacy, true);
              if (state.imported) save(legacyKey, emptyData());
            }
          }
          if (!active()) return false;
          if (edit) state = await updateSpotifyLists(session, edit(state.smartPlaylists));
          if (!active()) return false;
          if ((force || edit || resume) && !state.retryAfterSec && !recovery.current.until) state = await syncSpotifyLists(session, force);
        }
        if (!active()) return false;
        setSpotifyState(state);
        setLastRun(state.lastRun ? new Date(state.lastRun) : null);
        if (!state.connected) {
          if (getSession() === session) clearTokens();
          throw state.lastErrorCode === 'invalid_client' ? rejectedClient() : expiredSession();
        }
        if (recovery.current.until > Date.now()) return false;
        if (state.retryAfterSec) throw rateLimited(state.retryAfterSec);
        const library = await spotify.listPlaylists();
        if (active()) {
          setPlaylists(library);
          setPartialLibrary(Boolean(spotify.playlistLimit?.()));
        }
        const failure = state.lastError ?? state.smartPlaylists.find((list) => list.id === savingId)?.error;
        if (active()) setError(failure ?? '');
        return active() && !recovery.current.expired && !recovery.current.until && !failure;
      } catch (error) {
        if (active()) handleError(error);
        return false;
      } finally {
        if (active()) setSyncing(false);
      }
    }).finally(() => {
      if (spotifyWork.current === work) spotifyWork.current = null;
    });
    spotifyWork.current = work;
    return work;
  }, [session, spotify, handleError]);

  // An open editor belongs to the account it was opened under.
  useEffect(() => {
    if (mode === 'spotify') setEditing(null);
  }, [mode, session, setEditing]);

  const running = useRef(false);
  const queued = useRef<boolean | null>(null);

  const sync = useCallback(
    async (force = false, resume = false) => {
      if (mode === 'spotify') {
        syncSpotify(force, undefined, undefined, resume);
        return;
      }
      if (!dataKey) return;
      if (running.current) {
        queued.current = force || (queued.current ?? false);
        return;
      }
      running.current = true;
      setSyncing(true);
      const generation = spotifyGeneration.current;
      const active = () => spotifyGeneration.current === generation;
      const hooks: SyncHooks = {
        patch: (id, patch) =>
          updateData(dataKey, (d) => ({
            ...d,
            smartPlaylists: d.smartPlaylists.map((s) => (s.id === id ? { ...s, ...patch } : s)),
          })),
        log: (entry) =>
          updateData(dataKey, (d) => ({
            ...d,
            log: [{ ...entry, id: crypto.randomUUID(), at: new Date().toISOString() }, ...d.log].slice(0, LOG_LIMIT),
          })),
      };
      const run = async () => {
        if (!active()) return;
        await syncAll(provider, readData(dataKey).smartPlaylists, hooks, force);
        // Includes playlists created during this run.
        const library = await provider.listPlaylists();
        if (active()) setPlaylists(library);
      };
      try {
        // The lock stops two open tabs from creating the same playlist twice.
        if (navigator.locks) await navigator.locks.request('ssp-sync', run);
        else await run();
        if (active()) {
          setError('');
          setLastRun(new Date());
        }
      } catch (e) {
        if (active()) setError(asError(e).message);
      } finally {
        running.current = false;
        if (active()) setSyncing(false);
        setRevision((r) => r + 1);
        const next = queued.current;
        queued.current = null;
        if (next !== null) void latestSync.current(next);
      }
    },
    [dataKey, mode, provider, syncSpotify, updateData],
  );

  const latestSync = useRef(sync);
  latestSync.current = sync;

  useEffect(() => {
    setPlaylists([]);
    setPartialLibrary(false);
    setShown(null);
    void latestSync.current();
  }, [mode, session]);

  useEffect(() => {
    if (sessionError || rateLimitUntil) return;
    const timer = setInterval(() => void latestSync.current(), POLL_MS);
    return () => clearInterval(timer);
  }, [mode, session, sessionError, rateLimitUntil]);

  useEffect(() => {
    if (!rateLimitUntil) return;
    const remaining = () => Math.max(0, rateLimitUntil - Date.now());
    const clock = setInterval(() => setCountdown(Math.ceil(remaining() / 1000)), 250);
    let timer: number;
    const retry = () => {
      if (recovery.current.until !== rateLimitUntil) return;
      const left = remaining();
      if (left > 0) {
        timer = window.setTimeout(retry, Math.min(left, 2_147_483_647));
        return;
      }
      recovery.current.until = 0;
      setRateLimitUntil(0);
      void latestSync.current(false, true);
    };
    timer = window.setTimeout(retry, Math.min(remaining(), 2_147_483_647));
    return () => {
      clearInterval(clock);
      clearTimeout(timer);
    };
  }, [rateLimitUntil]);

  useEffect(() => {
    let cancelled = false;
    const onStorage = (event: StorageEvent) => {
      const current = getSession();
      if (mode === 'spotify' && current !== session) {
        recovery.current = { expired: false, until: 0 };
        setSessionError(null);
        setRateLimitUntil(0);
        setError('');
        spotifyGeneration.current++;
        spotifyWork.current = null;
        setSession(current);
        setSpotifyState(null);
        setSyncing(false);
        setLastRun(null);
        setSelection({ kind: 'smart', id: '' });
      }
      setRevision((r) => r + 1);
      if (mode === 'demo' && (event.key === `ssp.${DEMO_LIBRARY_KEY}` || event.key === null)) {
        demo.listPlaylists().then(
          (updated) => !cancelled && setPlaylists(updated),
          (e) => !cancelled && setError(asError(e).message),
        );
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      cancelled = true;
      window.removeEventListener('storage', onStorage);
    };
  }, [mode, session, demo]);

  const smart = data.smartPlaylists;
  const selected = selection.kind === 'smart' ? smart.find((s) => s.id === selection.id) ?? smart[0] : undefined;
  const source = selection.kind === 'source' ? playlists.find((p) => p.id === selection.id) : undefined;
  const managed = new Set(smart.map((s) => s.targetId));
  const sources = playlists.filter((p) => !managed.has(p.id) && !p.id.startsWith('demo-smart-'));
  const emptyLibrary = mode === 'spotify' && playlists.length === 1 && playlists[0].id === LIKED_ID && playlists[0].total === 0;
  const syncPaused = Boolean(sessionError || rateLimitUntil);
  const shownId = selected ? selected.targetId : source?.id;
  const selectedCover = selected && readCover(selected.id);
  const limit = rateLimitUntil ? cooldownStore.current() : undefined;

  useEffect(() => {
    if (!shownId || syncing || syncPaused || (!partialLibrary && !playlists.some((p) => p.id === shownId))) return;
    let cancelled = false;
    provider.getTracks(shownId).then(
      (tracks) => !cancelled && setShown({ id: shownId, tracks }),
      (e) => !cancelled && handleError(e),
    );
    return () => void (cancelled = true);
  }, [shownId, provider, revision, syncing, syncPaused, playlists, partialLibrary, handleError]);

  const [coverSaves, setCoverSaves] = useState(0);
  const [coverError, setCoverError] = useState('');
  const coverAttempts = useRef(new Set<string>());

  useEffect(() => setCoverError(''), [mode, session]);

  // A new playlist gets its ID from the first sync, so covers wait here until there is one.
  useEffect(() => {
    if (mode !== 'spotify' || syncPaused) return;
    let cancelled = false;
    uploadCovers(smart, spotify, session, coverAttempts.current).then(
      (problem) => !cancelled && problem !== undefined && setCoverError(problem),
      (e) => !cancelled && setCoverError(asError(e).message),
    );
    return () => void (cancelled = true);
  }, [mode, session, spotify, smart, syncPaused, coverSaves, lastRun]);

  const keepCover = (id: string, cover?: Cover) => {
    if (!cover) return;
    try {
      writeCover(id, cover);
      setCoverSaves((n) => n + 1);
    } catch {
      setCoverError('No queda espacio en el navegador para guardar la portada.');
    }
  };

  const switchMode = (next: Mode) => {
    recovery.current = { expired: false, until: 0 };
    setSessionError(null);
    setRateLimitUntil(0);
    setNotice(null);
    spotifyGeneration.current++;
    spotifyWork.current = null;
    save('mode', next);
    setMode(next);
    setSession(getSession());
    setSpotifyState(null);
    setSyncing(false);
    setError('');
    setEditing(null);
    setSelection({ kind: 'smart', id: '' });
    setLastRun(null);
  };

  const reconnect = async () => {
    const clientId = preferredClientId();
    if (!clientId) {
      setConnecting(true);
      return;
    }
    try {
      await startLogin(clientId);
    } catch (e) {
      setNotice(asError(e));
      setConnecting(true);
    }
  };

  const disconnectSpotify = async () => {
    setDisconnecting(true);
    try {
      await logout();
      switchMode('demo');
    } catch (error) {
      if (sessionError) setNotice(asError(error));
      else setError(asError(error).message);
    } finally {
      setDisconnecting(false);
    }
  };

  const viewDemo = () => hasRejectedSession() ? void disconnectSpotify() : switchMode('demo');

  const saveSmart = (list: SmartPlaylist, cover?: Cover) => {
    if (!dataKey) return;
    if (mode === 'spotify') {
      if (!editor || savingEditor.current || recovery.current.expired || recovery.current.until) return;
      keepCover(list.id, cover);
      savingEditor.current = editor;
      setSavingSpotify(true);
      void finishSpotifySave(
        () => syncSpotify(
          false,
          (lists) => lists.some((s) => s.id === list.id) ? lists.map((s) => (s.id === list.id ? list : s)) : [...lists, list],
          list.id,
        ),
        () => currentEditor.current === editor,
        () => {
          setSelection({ kind: 'smart', id: list.id });
          setEditing(null);
        },
      ).finally(() => {
        savingEditor.current = null;
        setSavingSpotify(false);
      });
      return;
    }
    keepCover(list.id, cover);
    updateData(dataKey, (d) => ({
      ...d,
      smartPlaylists: d.smartPlaylists.some((s) => s.id === list.id)
        ? d.smartPlaylists.map((s) =>
            // Sync fields may have changed while the editor was open.
            s.id === list.id
              ? { ...s, name: list.name, sourceId: list.sourceId, match: list.match, rules: list.rules, sort: list.sort, limit: list.limit, limitUnit: list.limitUnit, error: undefined }
              : s,
          )
        : [...d.smartPlaylists, list],
    }));
    setSelection({ kind: 'smart', id: list.id });
    setEditing(null);
    void latestSync.current();
  };

  const removeSmart = (list: SmartPlaylist) => {
    const keep = mode === 'spotify' ? ' La playlist ya creada en Spotify no se borra; solo deja de actualizarse.' : '';
    if (!dataKey || !window.confirm(`¿Eliminar la playlist inteligente “${list.name}”?${keep}`)) return;
    removeCover(list.id);
    if (mode === 'spotify') {
      syncSpotify(false, (lists) => lists.filter((s) => s.id !== list.id));
      return;
    }
    updateData(dataKey, (d) => ({ ...d, smartPlaylists: d.smartPlaylists.filter((s) => s.id !== list.id) }));
    if (list.targetId) {
      const library = readDemoLibrary();
      save(DEMO_LIBRARY_KEY, { ...library, playlists: library.playlists.filter((p) => p.id !== list.targetId) });
      void latestSync.current();
    }
  };

  const recreate = (list: SmartPlaylist) => {
    if (!dataKey) return;
    if (mode === 'spotify') {
      syncSpotify(false, (lists) => lists.map((s) => (s.id === list.id ? { ...s, targetId: null } : s)));
      return;
    }
    updateData(dataKey, (d) => ({
      ...d,
      smartPlaylists: d.smartPlaylists.map((s) => (s.id === list.id ? { ...s, targetId: undefined, error: undefined } : s)),
    }));
    void latestSync.current();
  };

  const addTrack = (playlistId: string, track: Track) => {
    save(DEMO_LIBRARY_KEY, addToDemoPlaylist(readDemoLibrary(), playlistId, track));
    setAdding(false);
    refresh();
    void latestSync.current();
  };

  const removeTrack = (sourceId: string, track: Track) => {
    try {
      demo.removeTrackFromSource(sourceId, track.id);
      refresh();
      void latestSync.current();
    } catch (e) {
      setError(asError(e).message);
    }
  };

  const resetDemo = () => {
    if (!window.confirm('¿Volver los datos de demostración al estado inicial?')) return;
    save(DEMO_LIBRARY_KEY, createDemoLibrary());
    save('data.demo', createDemoData());
    createDemoData().smartPlaylists.forEach((s) => removeCover(s.id));
    setEditing(null);
    setSelection({ kind: 'smart', id: 'sample-soda-80' });
    refresh();
    void latestSync.current();
  };

  const sourceName = (id: string) => playlists.find((p) => p.id === id)?.name ?? '…';

  return (
    <div className="flex min-h-screen flex-col lg:h-screen">
      <header className="flex flex-wrap items-center gap-3 border-b border-line bg-gradient-to-b from-raised to-panel px-4 py-3">
        <h1 className="text-lg font-bold tracking-tight">
          <span className="text-accent">♫</span> Playlists inteligentes
        </h1>
        <div
          className="mx-auto min-w-60 rounded-lg border border-line bg-[#0f1612] px-6 py-1 text-center font-mono text-xs text-emerald-200/80 shadow-inner max-sm:basis-full max-sm:[overflow-wrap:anywhere]"
          role="status"
        >
          <div>{mode === 'demo' ? 'MODO DEMO' : sessionError ? 'SESIÓN VENCIDA' : user ? `SPOTIFY · ${user.name}` : 'CONECTANDO…'}</div>
          <div>{syncPaused ? 'Sincronización en pausa' : busy ? 'Sincronizando…' : mode === 'spotify'
            ? `${lastRun ? `Sincronizado ${lastRun.toLocaleTimeString('es')} · ` : ''}${isStaticMode() ? 'Sincronización local' : '2do plano en servidor'}`
            : lastRun ? `Sincronizado ${lastRun.toLocaleTimeString('es')} · cada 30 s` : 'Sin sincronizar'}</div>
        </div>
        <button className="btn max-sm:px-3" onClick={() => void sync(true)} disabled={busy || syncPaused}>
          ⟳ Sincronizar ahora
        </button>
        {mode === 'demo' ? (
          <>
            <button className="btn-primary max-sm:px-3" onClick={() => (hasSession() ? switchMode('spotify') : void reconnect())}>
              Conectar con Spotify
            </button>
            {!hasSession() && preferredClientId() && (
              <button className="text-xs text-neutral-400 underline" onClick={() => setConnecting(true)}>
                Usar otro Client ID
              </button>
            )}
          </>
        ) : (
          <>
            <button className="btn" onClick={viewDemo} disabled={disconnecting}>
              Ver demo
            </button>
            <button className="btn" onClick={() => void disconnectSpotify()} disabled={disconnecting}>
              Desconectar
            </button>
          </>
        )}
        <HeaderMenu key={session} session={session} busy={busy} />
      </header>

      {mode === 'demo' && (
        <div className="flex flex-wrap items-center gap-3 border-b border-line bg-accent/10 px-4 py-2 text-sm">
          <span className="min-w-60 flex-1 max-sm:basis-full">
            Estás probando con datos de ejemplo. Agrega un tema a una lista origen y mira cómo las playlists inteligentes se
            actualizan solas.
          </span>
          <button className="btn-primary max-sm:min-w-0 max-sm:flex-1 max-sm:px-2 max-sm:text-center" onClick={() => setAdding(true)}>
            + Agregar tema a la lista origen
          </button>
          <button className="btn max-sm:px-3" onClick={resetDemo}>
            Reiniciar demo
          </button>
        </div>
      )}
      {notice && (
        <div className="flex flex-wrap items-center gap-3 border-b border-red-900 bg-red-950 px-4 py-2 text-sm text-red-200">
          <span role="alert" className="flex-1">{notice.message}</span>
          {canRetryLogin && (
            <>
              <button className="btn-primary" onClick={() => setConnecting(true)}>
                {noticeCode === 'invalid_client' ? 'Cambiar Client ID' : 'Reintentar conexión'}
              </button>
              <button className="btn" onClick={() => (mode === 'demo' ? setNotice(null) : viewDemo())} disabled={disconnecting}>
                Seguir en modo demo
              </button>
            </>
          )}
          <button className="btn" onClick={() => setNotice(null)}>
            Cerrar
          </button>
        </div>
      )}
      {sessionError && (
        <div className="flex flex-wrap items-center gap-3 border-b border-red-900 bg-red-950 px-4 py-2 text-sm text-red-200">
          <span role="alert" className="flex-1">{sessionError.message}</span>
          {sessionError.code === 'invalid_client' ? (
            <button className="btn-primary" onClick={() => setConnecting(true)}>Cambiar Client ID</button>
          ) : (
            <button className="btn-primary" onClick={() => void reconnect()}>Volver a conectar</button>
          )}
          <button className="btn" onClick={() => void disconnectSpotify()} disabled={disconnecting}>Usar modo demo</button>
        </div>
      )}
      {Boolean(rateLimitUntil) && (
        <div className="border-b border-amber-900 bg-amber-950 px-4 py-2 text-sm text-amber-200">
          <span role="alert">Spotify limitó las solicitudes. Reintentando automáticamente</span> en {waitLabel(countdown)}…
          {limit && (
            <span className="block text-xs text-amber-400">
              Consulta frenada: {limit.path}
              {!limit.told && ' · Spotify no dejó saber cuánto hay que esperar'}
            </span>
          )}
        </div>
      )}
      {mode === 'spotify' && partialLibrary && !syncPaused && (
        <div role="status" className="border-b border-amber-900 bg-amber-950 px-4 py-2 text-sm text-amber-200">
          Spotify no está dejando leer tu lista de playlists (/me/playlists). Puede que falten algunas; Canciones que te
          gustan sigue disponible y se reintenta solo.
        </div>
      )}
      {error && !syncPaused && (
        <div role="alert" className="border-b border-red-900 bg-red-950 px-4 py-2 text-sm text-red-200">
          {error}
        </div>
      )}
      {mode === 'spotify' && coverError && !syncPaused && (
        <div role="status" className="border-b border-amber-900 bg-amber-950 px-4 py-2 text-sm text-amber-200">
          {coverError}
        </div>
      )}
      {mode === 'spotify' && spotifyState?.playCountsError && !error && !syncPaused && (
        <div role="status" className="border-b border-amber-900 bg-amber-950 px-4 py-2 text-sm text-amber-200">
          {spotifyState.playCountsError}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <Sidebar
          sources={sources}
          smart={smart}
          selection={editing === 'new' ? null : selected ? { kind: 'smart', id: selected.id } : selection}
          onSelect={(next) => (setSelection(next), setEditing(null))}
          onNew={() => setEditing('new')}
          canCreate={dataKey !== null && sources.length > 0 && !emptyLibrary && !sessionError}
        />

        <main className="min-w-0 flex-1 overflow-auto p-4 lg:p-6">
          {editing ? (
            <fieldset disabled={savingSpotify}>
              <RuleBuilder
                key={editing === 'new' ? 'new' : editing.id}
                initial={editing === 'new' ? undefined : editing}
                sources={sources}
                provider={provider}
                playCounts={mode === 'spotify' ? spotifyState?.playCounts : undefined}
                playCountsError={mode === 'spotify' ? spotifyState?.playCountsError : undefined}
                paused={syncPaused}
                onLoadError={handleError}
                revision={mode === 'demo' ? revision : 0}
                withPopularity={mode === 'demo'}
                onSave={saveSmart}
                onCancel={() => setEditing(null)}
              />
            </fieldset>
          ) : selected || source ? (
            <>
              <div className="mb-4 flex flex-wrap items-end gap-3">
                {selectedCover && <img src={selectedCover.image} alt="Portada" className="size-20 rounded-md object-cover" />}
                <div className="min-w-0 flex-1 max-sm:basis-full max-sm:[overflow-wrap:anywhere]">
                  <p className="text-xs uppercase tracking-widest text-neutral-500">
                    {selected ? '⚙ Playlist inteligente' : 'Lista origen'}
                  </p>
                  <h2 className="text-2xl font-bold">{selected?.name ?? source!.name}</h2>
                  {selected && (
                    <p className="mt-1 text-sm text-neutral-400">
                      Desde <b>{sourceName(selected.sourceId)}</b> · {describeCriteria(selected)}
                    </p>
                  )}
                </div>
                {selected && (
                  <>
                    {mode === 'spotify' && selected.targetId && <OpenInSpotify targetId={selected.targetId} />}
                    <button className="btn" onClick={() => setEditing(selected)} disabled={Boolean(sessionError)}>
                      Editar reglas
                    </button>
                    <button className="btn" onClick={() => removeSmart(selected)} disabled={Boolean(sessionError)}>
                      Eliminar
                    </button>
                  </>
                )}
                {source && mode === 'demo' && (
                  <button className="btn" onClick={() => setAdding(true)}>
                    + Agregar tema
                  </button>
                )}
              </div>
              {selected?.error && (
                <div className="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-red-900 bg-red-950/60 px-3 py-2 text-sm text-red-200">
                  <span className="flex-1">{selected.error}</span>
                  {selected.targetId && !playlists.some((p) => p.id === selected.targetId) && (
                    <button className="btn" onClick={() => recreate(selected)} disabled={Boolean(sessionError)}>
                      Volver a crear
                    </button>
                  )}
                </div>
              )}
              {shown && shown.id === shownId ? (
                <TrackTable
                  tracks={shown.tracks}
                  provider={provider}
                  playCounts={mode === 'spotify' ? spotifyState?.playCounts : undefined}
                  withPopularity={mode === 'demo'}
                  withAdded={!selected}
                  onRemoveTrack={source && mode === 'demo' ? (track) => removeTrack(source.id, track) : undefined}
                />
              ) : (
                <p className="text-sm text-neutral-500">{selected?.error ? '' : 'Cargando temas…'}</p>
              )}
            </>
          ) : emptyLibrary ? (
            <div className="mx-auto mt-16 max-w-md text-center text-neutral-400">
              <h2 className="mb-2 text-xl font-bold text-white">Tu biblioteca de Spotify está vacía</h2>
              <p className="mb-4">
                Agregá al menos una canción a «Canciones que te gustan» o creá una playlist en Spotify para armar listas inteligentes.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <button className="btn-primary" onClick={() => void sync(true)} disabled={syncing || syncPaused}>Volver a verificar</button>
                <button className="btn" onClick={viewDemo} disabled={disconnecting}>Probar modo demo</button>
              </div>
            </div>
          ) : (
            <div className="mx-auto mt-16 max-w-md text-center text-neutral-400">
              <p className="mb-4">
                {dataKey
                  ? 'Todavía no tienes playlists inteligentes. Elige una lista origen y define tus reglas.'
                  : syncPaused || error ? '' : 'Conectando con tu cuenta…'}
              </p>
              {dataKey && (
                <button className="btn-primary" onClick={() => setEditing('new')} disabled={sources.length === 0}>
                  Nueva playlist inteligente
                </button>
              )}
            </div>
          )}
        </main>

        <SyncLog entries={data.log} />
      </div>

      {connecting && <ConnectModal onClose={() => setConnecting(false)} />}
      {adding && (
        <AddTrackModal
          library={readDemoLibrary()}
          smart={smart}
          initialPlaylistId={source?.id ?? (!editing ? selected?.sourceId : undefined)}
          preferredSmartId={!editing ? selected?.id : undefined}
          onAdd={addTrack}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}
