import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSpotifyProvider, type CachedTracks } from './spotify';
import { syncAll } from './sync';
import { LIKED_ID, type SmartPlaylist } from './types';

const item = (n: number) => ({ item: { type: 'track', id: `t${n}`, uri: `spotify:track:t${n}`, name: `T${n}`, artists: [{ id: 'a', name: 'A' }], album: { release_date: '1991' }, duration_ms: 1 } });

/** A library of 746 liked tracks, 58 playlists and one smart playlist that mirrors the likes. */
function library() {
  const paths: string[] = [];
  const liked = Array.from({ length: 746 }, (_, i) => item(i));
  const fetcher = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input));
    paths.push(url.pathname);
    const limit = Number(url.searchParams.get('limit') ?? 50);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const all: unknown[] = url.pathname === '/v1/me/playlists'
      ? Array.from({ length: 58 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, snapshot_id: '1', items: { total: 746 } }))
      : liked;
    url.searchParams.set('offset', String(offset + limit));
    return new Response(JSON.stringify({ items: all.slice(offset, offset + limit), total: all.length, next: offset + limit < all.length ? url.href : null }));
  });
  return { paths, fetcher };
}

const list: SmartPlaylist = { id: 's', name: 'P0', sourceId: LIKED_ID, targetId: 'p0', match: 'all', rules: [{ id: 'r', field: 'year', op: 'after', value: '1980' }], sort: 'source', limit: null };
const hooks = { patch() {}, log() {} };

function memory() {
  const entries = new Map<string, CachedTracks>();
  return { get: (id: string) => entries.get(id), set: (id: string, entry: CachedTracks) => void entries.set(id, entry) };
}

const provider = (fetcher: typeof fetch, stored: ReturnType<typeof memory>) =>
  createSpotifyProvider(async () => 'token', fetcher, undefined, undefined, undefined, { stored, listTtlMs: 5_000 });

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('requests on load', () => {
  it('downloads each list once, however many ask at once', async () => {
    const { paths, fetcher } = library();
    const spotify = provider(fetcher, memory());
    await Promise.all([spotify.listPlaylists(), spotify.listPlaylists()]);
    await Promise.all([spotify.getTracks(LIKED_ID), spotify.getTracks(LIKED_ID), spotify.getTracks('p0'), spotify.getTracks('p0')]);
    await syncAll(spotify, [list], hooks);
    // Liked count, two pages of playlists, 15 pages of likes, 15 of the target and one likes check by the sync.
    expect(paths).toHaveLength(34);
  });

  it('needs only a handful of requests on the next visit', async () => {
    const { paths, fetcher } = library();
    const stored = memory();
    await syncAll(provider(fetcher, stored), [list], hooks);
    paths.length = 0;
    const spotify = provider(fetcher, stored);
    await spotify.listPlaylists();
    expect(await spotify.getTracks('p0')).toHaveLength(746);
    await syncAll(spotify, [list], hooks);
    expect(paths).toEqual(['/v1/me/tracks', '/v1/me/playlists', '/v1/me/playlists', '/v1/me/tracks']);
  });
});

describe('genres as they arrive', () => {
  it('shows the tracks whose artists are all answered and leaves the rest pending', async () => {
    const lookup = async (_: Map<string, string>, onProgress?: (known: Map<string, string[]>) => void) => {
      onProgress?.(new Map([['a', ['rock']]]));
      return new Map([['a', ['rock']], ['b', ['pop']]]);
    };
    const spotify = createSpotifyProvider(async () => 'token', vi.fn(), undefined, lookup);
    const tracks = ['a', 'b'].map((id) => ({ id, uri: id, title: id, artists: [id], artistIds: [id], album: '', year: null, durationMs: 1, popularity: null }));
    const partial = vi.fn();
    expect((await spotify.withGenres!(tracks, partial)).map((t) => t.genres)).toEqual([['rock'], ['pop']]);
    expect(partial.mock.calls[0][0]).toEqual([{ ...tracks[0], genres: ['rock'] }]);
  });
});
