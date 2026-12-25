import { clearTokens } from './auth';
import { endpoint, expiredSession, rateLimited, retryAfterSeconds, SpotifyError, spotifyNetworkError } from './errors';
import { browserGenreStore, createGenreLookup } from './genres';
import { attachPlayCounts, recordPlays, type PlayHistory } from './plays';
import { ruleNeeds } from './rules';
import { LIKED_ID, type MusicProvider, type PlaylistInfo, type TopRange, type Track } from './types';

const API = 'https://api.spotify.com/v1';
const TOP_TTL_MS = 10 * 60_000;
const RECENT_TTL_MS = 60_000;

export interface CachedTracks {
  version: string;
  tracks: Track[];
  others: number;
}
const DESCRIPTION = 'Playlist inteligente. Se actualiza sola: los cambios hechos a mano se sobrescriben.';

export { SpotifyError } from './errors';

export function toTrack(raw: any): Track | null {
  // Episodes, unavailable entries and local files can't be written to a playlist.
  if (!raw || raw.type !== 'track' || raw.is_local || !raw.id) return null;
  const year = Number.parseInt(raw.album?.release_date ?? '', 10);
  return {
    id: raw.id,
    // With track relinking, the URI saved in the library is the original one.
    uri: raw.linked_from?.uri ?? raw.uri,
    title: raw.name,
    artists: (raw.artists ?? []).map((a: any) => a.name),
    artistIds: (raw.artists ?? []).map((a: any) => a.id ?? ''),
    album: raw.album?.name ?? '',
    year: year > 0 ? year : null,
    durationMs: raw.duration_ms,
    popularity: raw.popularity ?? null,
    albumImageUrl: raw.album?.images?.[0]?.url,
  };
}

const chunks = <T>(items: T[], size = 100) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

function parsePageUrl(path: string, base: URL) {
  try {
    return new URL(path, base);
  } catch {
    return null;
  }
}

export function createSpotifyProvider(
  getToken: (forceRefresh?: boolean, rejectedToken?: string) => Promise<string>,
  fetcher: typeof fetch = (...args) => fetch(...args),
  invalidateSession: (rejectedToken: string) => void = () => {
    if (typeof localStorage !== 'undefined') clearTokens();
  },
  lookupGenres = createGenreLookup(fetcher, undefined, browserGenreStore()),
  playCounts?: { get(): PlayHistory; save(history: PlayHistory): void },
  /** `stored` keeps tracks between visits; `listTtlMs` reuses a just-read playlist list. */
  { stored, listTtlMs = 0, remembered }: {
    stored?: { get(id: string): CachedTracks | undefined; set(id: string, entry: CachedTracks): void };
    listTtlMs?: number;
    /** With it, a limit on the playlist list leaves Liked Songs and the last known playlists. */
    remembered?: { get(): PlaylistInfo[]; set(playlists: PlaylistInfo[]): void };
  } = {},
): MusicProvider & { getUser(): Promise<{ id: string; name: string }>; recordRecentlyPlayed(force?: boolean): Promise<void> } {
  // Keeps idle polling cheap: tracks are only downloaded again when the version key changes.
  const cache = new Map<string, CachedTracks>();
  // Callers that ask for the same thing at once share one download.
  const pending = new Map<string, Promise<any>>();
  let listed: { at: number; playlists: PlaylistInfo[] } | undefined;
  const snapshots = new Map<string, string>();
  const others = new Map<string, number>();
  const blockedUntil = new Map<string, number>();
  let playlistLimit: SpotifyError | undefined;
  // Written here since they were last read, so what was kept is out of date.
  const written = new Set<string>();
  const tops = new Map<TopRange, { at: number; uris: Set<string> }>();
  let recentForbidden: SpotifyError | undefined;
  let recentAt = -Infinity;
  let recording: Promise<void> | undefined;

  function checkCooldown(path: string) {
    const left = (blockedUntil.get(endpoint(path)) ?? 0) - Date.now();
    if (left > 0) throw rateLimited(Math.ceil(left / 1000), true);
  }

  function block(path: string, seconds: number) {
    const until = Math.max(blockedUntil.get(endpoint(path)) ?? 0, Date.now() + seconds * 1000);
    blockedUntil.set(endpoint(path), until);
    return Math.ceil((until - Date.now()) / 1000);
  }

  async function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<any> {
    checkCooldown(path);
    const send = async (token: string) => {
      checkCooldown(path);
      try {
        return await fetcher(path.startsWith('http') ? path : `${API}${path}`, {
          method: init.method ?? 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: init.body ? JSON.stringify(init.body) : undefined,
        });
      } catch {
        throw spotifyNetworkError();
      }
    };
    const accessToken = await getToken(false);
    let response = await send(accessToken);
    if (response.status === 401) {
      const token = await getToken(true, accessToken).catch((error: unknown) => {
        if (!(error instanceof SpotifyError) || (error.code !== 'auth_expired' && error.code !== 'invalid_client')) {
          throw error;
        }
        invalidateSession(accessToken);
        if (error.code === 'invalid_client') throw error;
        throw expiredSession(401);
      });
      response = await send(token);
      if (response.status === 401) {
        invalidateSession(token);
        throw expiredSession(401);
      }
    }
    if (response.status === 429) {
      throw rateLimited(block(path, retryAfterSeconds(response.headers.get('Retry-After'))));
    }
    const text = await response.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // Some errors come back as plain text.
    }
    if (!response.ok) {
      const detail = data?.error?.message ?? text;
      const hint =
        response.status === 403
          ? ' Verifica que tu cuenta esté en “User Management” de la app y que el dueño de la app tenga Premium.'
          : '';
      throw new SpotifyError('api_error', `Spotify respondió ${response.status}: ${detail}.${hint}`, undefined, response.status);
    }
    return data;
  }

  async function allPages(path: string, first?: any): Promise<any[]> {
    let page = first ?? (await call(path));
    const items = [...page.items];
    let current = new URL(`${API}${path}`);
    const seen = new Set([current.href]);
    while (page.next) {
      const next = parsePageUrl(page.next, current);
      if (next) next.hash = '';
      if (!next || next.origin !== current.origin || !next.pathname.startsWith('/v1/') || seen.has(next.href)) {
        throw new SpotifyError('api_error', 'Spotify devolvió una página de la biblioteca inválida. Volvé a sincronizar.');
      }
      seen.add(next.href);
      page = await call(next.href);
      current = next;
      items.push(...page.items);
    }
    return items;
  }

  const parse = (items: any[]) =>
    items.flatMap((entry) => {
      const track = toTrack(entry?.item ?? entry?.track);
      return track ? [{ ...track, addedAt: entry.added_at ?? null }] : [];
    });

  async function topTracks(range: TopRange) {
    const cached = tops.get(range);
    if (cached && Date.now() - cached.at < TOP_TTL_MS) return cached.uris;
    const page = await call(`/me/top/tracks?time_range=${range}&limit=50`).catch((error: unknown) => {
      if (!(error instanceof SpotifyError) || error.status !== 403) throw error;
      throw new SpotifyError(
        'api_error',
        'Falta el permiso para leer tus temas más escuchados (user-top-read). Toca “Desconectar” (menú ☰) y vuelve a conectar Spotify para concederlo.',
        undefined,
        403,
      );
    });
    const uris = new Set<string>(page.items.flatMap((item: any) => toTrack(item)?.uri ?? []));
    tops.set(range, { at: Date.now(), uris });
    return uris;
  }

  function once<T>(key: string, load: () => Promise<T>): Promise<T> {
    let promise = pending.get(key) as Promise<T> | undefined;
    if (!promise) {
      promise = load().finally(() => pending.delete(key));
      pending.set(key, promise);
    }
    return promise;
  }

  async function withGenres(tracks: Track[], onProgress?: (tracks: Track[]) => void) {
    const artists = new Map<string, string>();
    for (const track of tracks) {
      track.artistIds?.forEach((id, i) => id && artists.set(id, track.artists[i]));
    }
    const fill = (t: Track, genres: Map<string, string[]>) =>
      ({ ...t, genres: [...new Set(t.artistIds?.flatMap((id) => genres.get(id) ?? []))] });
    // Tracks still being looked up are left out, so they don't read as having no genre.
    const genres = await (onProgress
      ? lookupGenres(artists, (known) =>
        onProgress(tracks.filter((t) => t.artistIds?.every((id) => !id || known.has(id))).map((t) => fill(t, known))))
      : lookupGenres(artists));
    return tracks.map((t) => fill(t, genres));
  }

  async function artistImage(artistId: string): Promise<string | undefined> {
    return (await call(`/artists/${artistId}`)).images?.[0]?.url;
  }

  async function uploadCover(id: string, jpeg: string) {
    const path = `/playlists/${id}/images`;
    checkCooldown(path);
    const response = await fetcher(`${API}${path}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${await getToken(false)}`, 'Content-Type': 'image/jpeg' },
      body: jpeg,
    }).catch(() => { throw spotifyNetworkError(); });
    if (response.ok) return;
    // Spotify answers 401 or 403 to a sign-in without the scope: that must not close the session.
    if (response.status === 401 || response.status === 403) {
      throw new SpotifyError(
        'api_error',
        'Para subir portadas, toca “Desconectar” (menú ☰) y vuelve a conectar Spotify una vez (permiso ugc-image-upload).',
        undefined,
        403,
      );
    }
    if (response.status === 429) {
      const seconds = retryAfterSeconds(response.headers.get('Retry-After'));
      block(path, seconds);
      throw rateLimited(seconds);
    }
    throw new SpotifyError('api_error', `Spotify respondió ${response.status} al subir la portada.`, undefined, response.status);
  }

  async function recordRecentlyPlayed(force = false) {
    if (!playCounts) return;
    if (recording) return recording;
    if (!force && Date.now() - recentAt < RECENT_TTL_MS) {
      if (recentForbidden) throw recentForbidden;
      return;
    }
    recording = (async () => {
      const page = await call('/me/player/recently-played?limit=50').catch((error: unknown) => {
        if (!(error instanceof SpotifyError) || error.code !== 'api_error' || error.status !== 403) throw error;
        recentAt = Date.now();
        recentForbidden = new SpotifyError(
          'api_error',
          'Falta el permiso para leer tus reproducciones recientes (user-read-recently-played). Toca “Desconectar” (menú ☰) y vuelve a conectar Spotify para concederlo.',
          undefined,
          403,
        );
        throw recentForbidden;
      });
      const { history, added } = recordPlays(playCounts.get(), page.items);
      if (added) playCounts.save(history);
      recentForbidden = undefined;
      recentAt = Date.now();
    })().finally(() => { recording = undefined; });
    return recording;
  }

  return {
    playlistLimit: () => playlistLimit,
    withGenres,
    artistImage,
    uploadCover,
    recordRecentlyPlayed,

    async withPlayCounts(tracks) {
      if (!playCounts) return tracks;
      if (!recentForbidden && tracks.length) {
        await recordRecentlyPlayed().catch((error: unknown) => {
          if (error !== recentForbidden) throw error;
        });
      }
      return attachPlayCounts(tracks, playCounts.get().counts);
    },

    async enrich(tracks, rules, sort) {
      const { genre, ranges, playCount } = ruleNeeds(rules, sort);
      let result = tracks;
      if (playCount && playCounts) {
        await recordRecentlyPlayed();
        result = attachPlayCounts(result, playCounts.get().counts);
      }
      if (ranges.length) {
        const top: [TopRange, Set<string>][] = [];
        for (const range of ranges) top.push([range, await topTracks(range)]);
        result = result.map((t) => ({ ...t, topRanges: top.filter(([, uris]) => uris.has(t.uri)).map(([range]) => range) }));
      }
      return genre ? withGenres(result) : result;
    },

    async getUser() {
      const me = await call('/me');
      return { id: me.id, name: me.display_name ?? me.id };
    },

    listPlaylists() {
      return once('playlists', async () => {
        if (listed && Date.now() - listed.at < listTtlMs) return [...listed.playlists];
        const liked = await call('/me/tracks?limit=1');
        const result: PlaylistInfo[] = [{ id: LIKED_ID, name: 'Canciones que te gustan', total: liked.total }];
        let playlists: any[];
        try {
          playlists = await allPages('/me/playlists?limit=50');
        } catch (error) {
          if (!remembered || !(error instanceof SpotifyError) || error.code !== 'rate_limited') throw error;
          playlistLimit = error;
          return [...result, ...remembered.get().filter((p) => p.id !== LIKED_ID)];
        }
        playlistLimit = undefined;
        for (const p of playlists) {
          // Items of Spotify's own playlists are not readable.
          if (!p || p.owner?.id === 'spotify') continue;
          snapshots.set(p.id, p.snapshot_id);
          result.push({ id: p.id, name: p.name, total: (p.items ?? p.tracks)?.total ?? 0, snapshotId: p.snapshot_id });
        }
        remembered?.set(result);
        listed = { at: Date.now(), playlists: result };
        return [...result];
      });
    },

    getTracks(id, force = false) {
      return once(`tracks:${id}:${force}`, async () => {
        let path: string;
        let first: any;
        let version: string | undefined;
        if (id === LIKED_ID) {
          path = '/me/tracks?limit=50';
          first = await call(path);
          // New likes show up on the first page and removals change the total.
          version = `${first.total}:${first.items.map((i: any) => i?.track?.uri).join()}`;
        } else {
          path = `/playlists/${id}/items?limit=50`;
          // Without the playlist list there's no telling whether it changed: keep what was read.
          version = playlistLimit ? '' : snapshots.get(id);
        }
        const cached = written.has(id) ? undefined : cache.get(id) ?? stored?.get(id);
        if (!force && cached && version !== undefined && (version === '' || cached.version === version)) {
          cache.set(id, cached);
          others.set(id, cached.others);
          return cached.tracks;
        }
        const items = await allPages(path, first);
        const tracks = parse(items);
        written.delete(id);
        others.set(id, items.length - tracks.length);
        if (version !== undefined) {
          const entry = { version, tracks, others: items.length - tracks.length };
          cache.set(id, entry);
          stored?.set(id, entry);
        }
        return tracks;
      });
    },

    otherItems: (id) => others.get(id) ?? 0,

    async createPlaylist(name) {
      const p = await call('/me/playlists', {
        method: 'POST',
        body: { name, public: false, description: DESCRIPTION },
      });
      listed = undefined;
      return { id: p.id, name: p.name, total: 0 };
    },

    async renamePlaylist(id, name) {
      listed = undefined;
      await call(`/playlists/${id}`, { method: 'PUT', body: { name } });
    },

    async writePlaylist(id, plan, desired) {
      const path = `/playlists/${id}/items`;
      cache.delete(id);
      written.add(id);
      snapshots.delete(id);
      listed = undefined;
      if (plan.strategy === 'incremental') {
        for (const uris of chunks(plan.removed)) {
          await call(path, { method: 'DELETE', body: { items: uris.map((uri) => ({ uri })) } });
        }
        for (const uris of chunks(plan.added)) await call(path, { method: 'POST', body: { uris } });
        return;
      }
      const [head = [], ...rest] = chunks(desired.map((t) => t.uri));
      await call(path, { method: 'PUT', body: { uris: head } });
      for (const uris of rest) await call(path, { method: 'POST', body: { uris } });
    },
  };
}
