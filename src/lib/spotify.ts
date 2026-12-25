import { clearTokens } from './auth';
import { expiredSession, rateLimited, retryAfterSeconds, SpotifyError, spotifyNetworkError } from './errors';
import { LIKED_ID, type MusicProvider, type PlaylistInfo, type Track } from './types';

const API = 'https://api.spotify.com/v1';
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
    album: raw.album?.name ?? '',
    year: year > 0 ? year : null,
    durationMs: raw.duration_ms,
    popularity: raw.popularity ?? null,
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
): MusicProvider & { getUser(): Promise<{ id: string; name: string }> } {
  // Keeps idle polling cheap: tracks are only downloaded again when the version key changes.
  const cache = new Map<string, { version: string; tracks: Track[] }>();
  const snapshots = new Map<string, string>();
  const others = new Map<string, number>();
  let blockedUntil = 0;

  function checkCooldown() {
    if (Date.now() < blockedUntil) {
      throw rateLimited(Math.ceil((blockedUntil - Date.now()) / 1000), true);
    }
  }

  async function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<any> {
    checkCooldown();
    const send = async (token: string) => {
      checkCooldown();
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
      const seconds = retryAfterSeconds(response.headers.get('Retry-After'));
      blockedUntil = Math.max(blockedUntil, Date.now() + seconds * 1000);
      throw rateLimited(Math.ceil((blockedUntil - Date.now()) / 1000));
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

  return {
    async getUser() {
      const me = await call('/me');
      return { id: me.id, name: me.display_name ?? me.id };
    },

    async listPlaylists() {
      const [liked, playlists] = [await call('/me/tracks?limit=1'), await allPages('/me/playlists?limit=50')];
      const result: PlaylistInfo[] = [{ id: LIKED_ID, name: 'Canciones que te gustan', total: liked.total }];
      for (const p of playlists) {
        // Items of Spotify's own playlists are not readable.
        if (!p || p.owner?.id === 'spotify') continue;
        snapshots.set(p.id, p.snapshot_id);
        result.push({ id: p.id, name: p.name, total: (p.items ?? p.tracks)?.total ?? 0, snapshotId: p.snapshot_id });
      }
      return result;
    },

    async getTracks(id, force = false) {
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
        version = snapshots.get(id);
      }
      const cached = cache.get(id);
      if (!force && version && cached?.version === version) return cached.tracks;
      const items = await allPages(path, first);
      const tracks = parse(items);
      others.set(id, items.length - tracks.length);
      if (version) cache.set(id, { version, tracks });
      return tracks;
    },

    otherItems: (id) => others.get(id) ?? 0,

    async createPlaylist(name) {
      const p = await call('/me/playlists', {
        method: 'POST',
        body: { name, public: false, description: DESCRIPTION },
      });
      return { id: p.id, name: p.name, total: 0 };
    },

    async renamePlaylist(id, name) {
      await call(`/playlists/${id}`, { method: 'PUT', body: { name } });
    },

    async writePlaylist(id, plan, desired) {
      const path = `/playlists/${id}/items`;
      cache.delete(id);
      snapshots.delete(id);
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
