import { expiredSession, rateLimited, rejectedClient, retryAfterSeconds, SpotifyError, spotifyNetworkError } from './errors';
import { normalizePlayHistory, type PlayHistory } from './plays';
import { cooldownStore, spotifyFetch } from './pacing';
import { createSpotifyProvider, type CachedTracks } from './spotify';
import { load, save } from './storage';
import { syncAll } from './sync';

import type { ModeData, PlaylistInfo, SmartPlaylist } from './types';

const SCOPES = [
  'user-library-read',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
  'user-top-read',
  'user-read-recently-played',
  'ugc-image-upload',
].join(' ');

const LIST_TTL_MS = 5_000;
const TOKENS_KEY = 'ssp.tokens';
const PENDING_KEY = 'ssp.pkce';

interface Tokens {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Identifies one sign-in; kept across refreshes. */
  session?: string;
}

interface Session {
  userId: string;
  sessionKey: string;
  rejected?: true;
}

export interface SpotifyState extends ModeData {
  user: { id: string; name: string };
  connected: boolean;
  canImport: boolean;
  imported?: boolean;
  syncing: boolean;
  lastRun: string | null;
  lastError: string | null;
  lastErrorCode?: 'invalid_client' | 'auth_expired';
  retryAfterSec?: number;
  intervalMs: number;
  playCounts?: PlayHistory['counts'];
  playCountsError?: string;
}

export const isStaticMode = () => import.meta.env.VITE_STATIC_MODE === 'true';
export const callbackPath = () => `${import.meta.env.BASE_URL}callback`;
export const redirectUri = () => `${window.location.origin}${callbackPath()}`;

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const randomString = () => base64Url(crypto.getRandomValues(new Uint8Array(48)));

function readTokens(): Tokens | Session | null {
  try {
    const saved = JSON.parse(localStorage.getItem(TOKENS_KEY) ?? 'null');
    return saved && typeof saved === 'object' ? saved : null;
  } catch {
    return null;
  }
}

export function getTokens(): Tokens | Session | null {
  const saved = readTokens();
  return saved && 'sessionKey' in saved && (saved.rejected || isStaticMode()) ? null : saved;
}

export function getStaticRefreshToken(expected: string) {
  const saved = getTokens();
  return isStaticMode() && expected && getSession() === expected && saved && !('sessionKey' in saved)
    ? saved.refreshToken : null;
}

const ACCOUNT_KEY = 'account';

/**
 * The rules kept in this browser, readable while Spotify won't say whose account this is.
 * Null when there's no telling which saved account is the connected one.
 */
export function getStaticSmartPlaylists(expected: string): SmartPlaylist[] | null {
  const account = load<{ session: string; id: string } | null>(ACCOUNT_KEY, () => null);
  let key = account?.session === expected ? `data.spotify.${account.id}` : '';
  if (!key) {
    const kept = Object.keys(localStorage).filter((k) => k.startsWith('ssp.data.spotify.'));
    if (kept.length !== 1) return null;
    key = kept[0].slice('ssp.'.length);
  }
  return readBrowserData(key).smartPlaylists;
}

export const hasSession = () => Boolean(getSession());

export function hasRejectedSession() {
  const saved = readTokens();
  return !isStaticMode() && Boolean(saved && 'sessionKey' in saved && saved.rejected);
}

export function getSession() {
  const saved = getTokens();
  return !saved ? '' : 'sessionKey' in saved ? saved.sessionKey : saved.session ?? saved.refreshToken;
}

export function clearTokens() {
  const saved = readTokens();
  if (saved && 'sessionKey' in saved) {
    localStorage.setItem(TOKENS_KEY, JSON.stringify({ ...saved, rejected: true }));
  } else {
    localStorage.removeItem(TOKENS_KEY);
  }
}

export const isValidClientId = (id: string): boolean => /^[0-9a-f]{32}$/i.test(id.trim());
/** The app this build signs in with, so that nobody has to paste its Client ID. */
const builtInClientId = () => import.meta.env.VITE_SPOTIFY_CLIENT_ID?.trim() ?? '';

/** The Client ID to sign in with without asking: the last one typed, or the build's. */
export function preferredClientId(): string {
  return [load('clientId', () => ''), builtInClientId()].find(isValidClientId)?.trim() ?? '';
}

/** Remembers a Client ID of one's own. The build's isn't kept, so that changing it reaches everyone. */
function rememberClientId(id: string) {
  if (id === builtInClientId()) localStorage.removeItem('ssp.clientId');
  else save('clientId', id);
}

/** The Client ID this browser holds, connected or not. */
export function getStaticClientId(): string | null {
  if (!isStaticMode()) return null;
  const saved = getTokens();
  return (saved && !('sessionKey' in saved) ? saved.clientId : load('clientId', () => '')) || null;
}

export const invalidClientIdMessage =
  'Un Client ID de Spotify tiene 32 caracteres hexadecimales (0–9, a–f). Copialo desde el Spotify Developer Dashboard.';
function assertSession(expected: string) {
  const current = getSession();
  if (!current) throw expiredSession();
  if (current !== expected) throw new SpotifyError('auth_expired', 'La cuenta de Spotify cambió en otra pestaña.');
}

async function request<T>(path: string, method = 'GET', body?: unknown, session?: Session): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: {
      ...(session ? { Authorization: `Bearer ${session.sessionKey}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => { throw spotifyNetworkError(); });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    if (data?.code === 'invalid_client') {
      throw new SpotifyError('invalid_client', data.error ?? rejectedClient().message, undefined, response.status);
    }
    if (response.status === 401) throw expiredSession(response.status);
    if (response.status === 429) throw rateLimited(retryAfterSeconds(response.headers.get('Retry-After')));
    if (data?.code === 'network') throw spotifyNetworkError();
    throw new SpotifyError('api_error', data?.error ?? 'No se pudo conectar con el servidor.', undefined, response.status);
  }
  return data;
}

async function register(tokens: Tokens, expected: string): Promise<Session> {
  const { user, sessionKey } = await request<SpotifyState & { sessionKey: string }>('auth/session', 'POST', tokens);
  const session = { userId: user.id, sessionKey };
  if (getSession() !== expected) {
    await request<void>('auth/session', 'DELETE', undefined, session).catch(() => {});
    assertSession(expected);
  }
  localStorage.setItem(TOKENS_KEY, JSON.stringify(session));
  return session;
}

let registering: { expected: string; promise: Promise<Session> } | undefined;

async function ensureSession(expected: string) {
  assertSession(expected);
  const saved = getTokens()!;
  if ('sessionKey' in saved) return saved;
  if (registering?.expected === expected) return registering.promise;
  const promise = register(saved, expected).catch((error: unknown) => {
    clearRejectedSession(expected, error);
    throw error;
  }).finally(() => {
    if (registering?.promise === promise) registering = undefined;
  });
  registering = { expected, promise };
  return promise;
}

export async function logout() {
  cooldownStore.clear();
  if (isStaticMode()) {
    localStorage.removeItem(TOKENS_KEY);
    return;
  }
  const saved = readTokens();
  const expected = getSession();
  if (saved && 'sessionKey' in saved) {
    try {
      await request<void>('auth/session', 'DELETE', undefined, saved);
    } catch (error) {
      if (!(error instanceof SpotifyError && error.status === 401)) throw error;
    }
    const current = readTokens();
    if (current && 'sessionKey' in current && current.sessionKey === saved.sessionKey) {
      localStorage.removeItem(TOKENS_KEY);
    }
    return;
  }
  if (getSession() === expected) localStorage.removeItem(TOKENS_KEY);
}

async function authenticated<T>(session: Session, path: string, method?: string, body?: unknown) {
  assertSession(session.sessionKey);
  const data = await request<T>(path, method, body, session).catch((error: unknown) => {
    clearRejectedSession(session.sessionKey, error);
    throw error;
  });
  assertSession(session.sessionKey);
  return data;
}

function clearRejectedSession(expected: string, error: unknown) {
  if (getSession() === expected && error instanceof SpotifyError &&
    (error.code === 'invalid_client' || error.code === 'auth_expired')) clearTokens();
}

export const connectSpotify = async (expected: string) => {
  if (!isStaticMode()) return (await ensureSession(expected)).sessionKey;
  assertSession(expected);
  return expected;
};

export const getSpotifyState = async (expected: string) =>
  isStaticMode()
    ? withBrowserState(expected, async ({ read, provider }) => {
      const playCountsError = await collectBrowserPlays(provider);
      return { ...read(), playCountsError };
    })
    : authenticated<SpotifyState>(await ensureSession(expected), 'state');

export type SpotifyDefinition = SmartPlaylist | (Omit<SmartPlaylist, 'targetId'> & { targetId: null });

export const updateSpotifyLists = async (expected: string, smartPlaylists: SpotifyDefinition[], migrate = false) =>
  isStaticMode()
    ? withBrowserState(expected, ({ read, write }) => {
      const state = read();
      const previous = new Map(state.smartPlaylists.map((list) => [list.id, list]));
      state.smartPlaylists = smartPlaylists.map(({
        targetId, lastSync: _lastSync, trackCount: _trackCount, error: _error, ...definition
      }) => {
        const old = targetId === null ? undefined : previous.get(definition.id);
        return {
          ...definition,
          targetId: old?.targetId,
          lastSync: old?.lastSync,
          trackCount: old?.trackCount,
          error: old?.error,
        };
      });
      write(state);
      return state;
    })
    : authenticated<SpotifyState>(await ensureSession(expected), 'smart-playlists', 'PUT', { smartPlaylists, migrate });

export const syncSpotifyLists = async (expected: string, force: boolean) =>
  isStaticMode()
    ? withBrowserState(expected, async ({ read, write, provider }) => {
      const playCountsError = await collectBrowserPlays(provider, force);
      const state = read();
      state.playCountsError = playCountsError;
      if (!state.smartPlaylists.length) return state;
      await syncAll(provider, state.smartPlaylists, {
        patch(id, patch) {
          Object.assign(state.smartPlaylists.find((list) => list.id === id)!, patch);
          write(state);
        },
        log(entry) {
          state.log = [{ ...entry, id: crypto.randomUUID(), at: new Date().toISOString() }, ...state.log].slice(0, 100);
          write(state);
        },
      }, force);
      state.lastRun = new Date().toISOString();
      write(state);
      return { ...state, playCounts: read().playCounts };
    })
    : authenticated<SpotifyState>(await ensureSession(expected), 'sync', 'POST', { force });

async function collectBrowserPlays(provider: ReturnType<typeof createSpotifyProvider>, force = false) {
  try {
    await provider.recordRecentlyPlayed(force);
  } catch (error) {
    // Play counts are extra: Spotify limiting them must not hold up the rest.
    if (!(error instanceof SpotifyError) || (error.status !== 403 && error.status !== 429)) throw error;
    return error.message;
  }
}

type BrowserData = ModeData & { lastRun?: string | null; playHistory?: PlayHistory };

const TRACKS_PREFIX = 'ssp.tracks.v1.';
const TRACKS_LIMIT = 1_500_000;

/** Downloaded tracks, per account. The space is capped: the smart playlists live in the same storage. */
function trackStore(account: () => string) {
  const keyOf = (id: string) => `${TRACKS_PREFIX}${account()}.${id}`;
  return {
    get(id: string): CachedTracks | undefined {
      if (!account()) return;
      try {
        return JSON.parse(localStorage.getItem(keyOf(id)) ?? 'null') ?? undefined;
      } catch {
        return undefined;
      }
    },
    set(id: string, entry: CachedTracks) {
      if (!account()) return;
      try {
        const key = keyOf(id);
        const value = JSON.stringify(entry);
        localStorage.removeItem(key);
        const stored = Object.keys(localStorage).filter((k) => k.startsWith(TRACKS_PREFIX));
        const used = stored.reduce((sum, k) => sum + localStorage.getItem(k)!.length, 0);
        if (used + value.length > TRACKS_LIMIT) stored.forEach((k) => localStorage.removeItem(k));
        if (value.length <= TRACKS_LIMIT) localStorage.setItem(key, value);
      } catch {
        // No room left: the tracks stay in memory.
      }
    },
  };
}

/** The last playlist list Spotify gave, for when it won't give a new one. */
function playlistStore(account: () => string) {
  return {
    get: () => load<PlaylistInfo[]>(`playlists.${account()}`, () => []),
    set(playlists: PlaylistInfo[]) {
      try {
        if (account()) save(`playlists.${account()}`, playlists);
      } catch {
        // No room left: nothing to fall back on.
      }
    },
  };
}

const readBrowserData = (key: string) => load<BrowserData>(key, () => ({ smartPlaylists: [], log: [] }));

function makeBrowserSpotify(expected: string) {
  let key = '';
  let account: Promise<{ id: string; name: string }> | undefined;
  const provider = createSpotifyProvider(
    (force, rejectedToken) => getAccessToken(force, expected, rejectedToken),
    spotifyFetch,
    (rejectedToken) => {
      const saved = getTokens();
      if (getSession() === expected && saved && !('sessionKey' in saved) && saved.accessToken === rejectedToken) clearTokens();
    },
    undefined,
    {
      get: () => normalizePlayHistory(readBrowserData(key).playHistory),
      save: (playHistory) => {
        assertSession(expected);
        save(key, { ...readBrowserData(key), playHistory });
      },
    },
    { stored: trackStore(() => key), listTtlMs: LIST_TTL_MS, remembered: playlistStore(() => key) },
  );
  const user = () => account ??= provider.getUser().then((found) => {
    if (!found?.id) throw new SpotifyError('api_error', 'Spotify no devolvió una cuenta válida.');
    key = `data.spotify.${found.id}`;
    save(ACCOUNT_KEY, { session: expected, id: found.id });
    return found;
  }).catch((error: unknown) => {
    account = undefined;
    throw error;
  });
  return { expected, provider, user };
}

let browserSpotify: ReturnType<typeof makeBrowserSpotify> | undefined;

const browserFor = (expected: string) =>
  browserSpotify?.expected === expected ? browserSpotify : (browserSpotify = makeBrowserSpotify(expected));

/** In static mode the page and the sync share one provider, and with it what it already downloaded. */
export const browserProvider = (expected: string) => browserFor(expected).provider;

async function withBrowserState(
  expected: string,
  action: (context: { read: () => SpotifyState; write: (state: SpotifyState) => void; provider: ReturnType<typeof createSpotifyProvider> }) => SpotifyState | Promise<SpotifyState>,
): Promise<SpotifyState> {
  assertSession(expected);
  const browser = browserFor(expected);
  const user = await browser.user();
  const key = `data.spotify.${user.id}`;
  const read = (): SpotifyState => {
    const { smartPlaylists, log, lastRun, playHistory } = readBrowserData(key);
    return {
      smartPlaylists, log, user, connected: true, canImport: false, syncing: false,
      lastRun: lastRun ?? null, lastError: null, intervalMs: 30 * 60_000,
      playCounts: normalizePlayHistory(playHistory).counts,
    };
  };
  const write = ({ smartPlaylists, log, lastRun }: SpotifyState) => {
    assertSession(expected);
    save(key, { ...readBrowserData(key), smartPlaylists, log, lastRun });
  };
  const run = async () => {
    assertSession(expected);
    const result = await action({ read, write, provider: browser.provider });
    assertSession(expected);
    return result;
  };
  return globalThis.navigator?.locks ? navigator.locks.request(`ssp-${key}`, run) : run();
}

export async function startLogin(clientId: string) {
  if (!isValidClientId(clientId)) throw new SpotifyError('invalid_client', invalidClientIdMessage);
  clientId = clientId.trim();
  cooldownStore.clear();
  if (!crypto.subtle) {
    throw new SpotifyError('api_error', 'Spotify requiere HTTPS o http://127.0.0.1 para iniciar sesión.');
  }
  const verifier = randomString();
  const state = randomString();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ clientId, verifier, state }));
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri(),
    scope: SCOPES,
    state,
    code_challenge_method: 'S256',
    code_challenge: base64Url(new Uint8Array(digest)),
  });
  window.location.assign(`https://accounts.spotify.com/authorize?${params}`);
}

async function requestTokens(clientId: string, body: Record<string, string>, fetcher = fetch) {
  const response = await fetcher('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, ...body }),
  }).catch(() => { throw spotifyNetworkError(); });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (data?.error === 'invalid_client') {
      throw rejectedClient(response.status);
    }
    if (body.refresh_token && (data?.error === 'invalid_grant' || response.status === 401)) {
      throw expiredSession(response.status);
    }
    if (response.status === 429) {
      const seconds = retryAfterSeconds(response.headers.get('Retry-After'));
      if (body.refresh_token) throw rateLimited(seconds);
      throw new SpotifyError('rate_limited', `Spotify limitó las solicitudes. Esperá ${seconds} s y volvé a conectar.`, seconds, 429);
    }
    throw new SpotifyError('api_error', `Spotify rechazó la solicitud de sesión (${response.status}). Volvé a intentar.`, undefined, response.status);
  }
  const refreshToken = data?.refresh_token ?? body.refresh_token;
  if (!data?.access_token || !Number.isFinite(data.expires_in) || !refreshToken) {
    throw new SpotifyError('api_error', 'Spotify devolvió una sesión incompleta. Volvé a intentar.');
  }
  const tokens: Tokens = {
    clientId,
    accessToken: data.access_token,
    refreshToken,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  return tokens;
}

export const refreshSpotifyTokens = (clientId: string, refreshToken: string, fetcher?: typeof fetch) =>
  requestTokens(clientId, { grant_type: 'refresh_token', refresh_token: refreshToken }, fetcher);

export async function completeLogin(search: string) {
  const params = new URLSearchParams(search);
  const stored = sessionStorage.getItem(PENDING_KEY);
  sessionStorage.removeItem(PENDING_KEY);
  const error = params.get('error');
  if (error === 'access_denied') {
    throw new SpotifyError('auth_cancelled', 'Cancelaste el inicio de sesión en Spotify. Podés volver a intentarlo cuando quieras.');
  }
  if (error) {
    throw new SpotifyError('auth_cancelled', `Spotify no pudo completar la conexión (${error}). Podés volver a intentarlo.`);
  }
  let pending: { clientId: string; state: string; verifier: string } | null = null;
  try {
    pending = JSON.parse(stored ?? 'null');
  } catch {
    // Treat corrupt login data as an expired attempt.
  }
  const code = params.get('code');
  if (!pending?.state || !pending.verifier || !code || params.get('state') !== pending.state) {
    throw new SpotifyError('auth_state_mismatch', 'La sesión de inicio de sesión venció o no coincide. Intentá conectar de nuevo.');
  }
  cooldownStore.clear();
  const expected = getSession();
  const tokens = await requestTokens(pending.clientId, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
    code_verifier: pending.verifier,
  });
  rememberClientId(pending.clientId);
  if (isStaticMode()) {
    if (getSession() !== expected) assertSession(expected);
    localStorage.setItem(TOKENS_KEY, JSON.stringify({ ...tokens, session: randomString() }));
  } else {
    await register(tokens, expected);
  }
}

let refreshing: { expected: string; promise: Promise<string> } | undefined;

async function getBrowserAccessToken(force: boolean, expected: string, rejectedToken?: string) {
  assertSession(expected);
  if (refreshing?.expected === expected) return refreshing.promise;
  const renew = async () => {
    assertSession(expected);
    const saved = getTokens();
    if (!saved || 'sessionKey' in saved) throw expiredSession();
    if (saved.expiresAt > Date.now() + 60_000 && (!force || (rejectedToken && saved.accessToken !== rejectedToken))) {
      return saved.accessToken;
    }
    const tokens = await refreshSpotifyTokens(saved.clientId, saved.refreshToken).catch((error: unknown) => {
      clearRejectedSession(expected, error);
      throw error;
    });
    assertSession(expected);
    localStorage.setItem(TOKENS_KEY, JSON.stringify({ ...tokens, session: expected }));
    return tokens.accessToken;
  };
  const promise = (globalThis.navigator?.locks ? navigator.locks.request('ssp-token-refresh', renew) : renew()).finally(() => {
    if (refreshing?.promise === promise) refreshing = undefined;
  });
  refreshing = { expected, promise };
  return promise;
}

let lastToken: { sessionKey: string; accessToken: string; expiresAt: number } | undefined;
let requesting: { sessionKey: string; promise: Promise<string> } | undefined;

export async function getAccessToken(forceRefresh = false, expected = getSession(), rejectedToken?: string): Promise<string> {
  if (isStaticMode()) return getBrowserAccessToken(forceRefresh, expected, rejectedToken);
  const session = await ensureSession(expected);
  assertSession(session.sessionKey);
  if (requesting?.sessionKey === session.sessionKey) {
    const accessToken = await requesting.promise;
    assertSession(session.sessionKey);
    if (!forceRefresh || accessToken !== rejectedToken) return accessToken;
  }
  if (lastToken?.sessionKey === session.sessionKey && lastToken.expiresAt > Date.now() + 60_000 &&
    (!forceRefresh || (rejectedToken && rejectedToken !== lastToken.accessToken))) return lastToken.accessToken;
  const promise = authenticated<{ accessToken: string; expiresAt: number }>(
    session, `auth/token${forceRefresh ? '?force=1' : ''}`,
  ).then((token) => {
    lastToken = { ...token, sessionKey: session.sessionKey };
    return token.accessToken;
  }).finally(() => {
    if (requesting?.promise === promise) requesting = undefined;
  });
  requesting = { promise, sessionKey: session.sessionKey };
  return promise;
}
