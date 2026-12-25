import { describe, expect, it } from 'vitest';
import { createSpotifyProvider, toTrack } from './spotify';
import { syncAll } from './sync';
import { LIKED_ID, type SmartPlaylist } from './types';

const raw = (id: string, extra = {}) => ({
  id,
  uri: `spotify:track:${id}`,
  type: 'track',
  name: id,
  artists: [{ name: 'Soda Stereo' }],
  album: { name: 'Signos', release_date: '1986-11-10' },
  duration_ms: 1000,
  ...extra,
});

function fake(routes: (url: string, method: string) => unknown) {
  const calls: { url: string; method: string; body: any }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url: url.replace('https://api.spotify.com/v1', ''), method: init.method!, body: init.body && JSON.parse(init.body as string) });
    const result = routes(calls.at(-1)!.url, init.method!);
    return result instanceof Response ? result : new Response(JSON.stringify(result ?? {}));
  }) as typeof fetch;
  return { calls, provider: createSpotifyProvider(async () => 'token', fetcher) };
}

describe('toTrack', () => {
  it('normalizes a track and skips what cannot be copied', () => {
    expect(toTrack(raw('a'))).toMatchObject({ year: 1986, popularity: null, artists: ['Soda Stereo'] });
    expect(toTrack(raw('a', { linked_from: { uri: 'spotify:track:original' } }))?.uri).toBe('spotify:track:original');
    for (const skipped of [null, raw('a', { is_local: true }), raw('a', { type: 'episode' })]) {
      expect(toTrack(skipped)).toBeNull();
    }
  });
});

describe('Spotify provider', () => {
  it('pages through liked songs and reuses them until the library changes', async () => {
    let total = 2;
    const { calls, provider } = fake((url) =>
      url.includes('offset')
        ? { items: [{ track: raw('b') }], next: null }
        : { total, items: [{ track: raw('a') }], next: 'https://api.spotify.com/v1/me/tracks?offset=50' },
    );
    expect((await provider.getTracks(LIKED_ID)).map((t) => t.id)).toEqual(['a', 'b']);
    await provider.getTracks(LIKED_ID);
    expect(calls).toHaveLength(3);
    total = 3;
    await provider.getTracks(LIKED_ID);
    expect(calls).toHaveLength(5);
  });

  it('reads playlist entries from the items endpoint', async () => {
    const { calls, provider } = fake(() => ({ items: [{ item: raw('a') }, { item: null }], next: null }));
    expect(await provider.getTracks('p1')).toHaveLength(1);
    expect(calls[0].url).toBe('/playlists/p1/items?limit=50');
  });

  it('replaces in batches of 100 and applies incremental changes', async () => {
    const { calls, provider } = fake(() => ({}));
    const desired = Array.from({ length: 150 }, (_, i) => toTrack(raw(String(i)))!);
    await provider.writePlaylist('p', { strategy: 'replace', added: [], removed: [] }, desired);
    expect(calls.map((c) => [c.method, c.body.uris.length])).toEqual([['PUT', 100], ['POST', 50]]);
    calls.length = 0;
    await provider.writePlaylist('p', { strategy: 'incremental', added: ['x'], removed: ['y'] }, desired);
    expect(calls.map((c) => [c.method, c.body])).toEqual([
      ['DELETE', { items: [{ uri: 'y' }] }],
      ['POST', { uris: ['x'] }],
    ]);
  });

  it('keeps the date each entry was added', async () => {
    const { provider } = fake(() => ({ items: [{ added_at: '2026-01-02T03:04:05Z', item: raw('a') }], next: null }));
    expect((await provider.getTracks('p1'))[0].addedAt).toBe('2026-01-02T03:04:05Z');
  });

  it('creates private playlists on /me/playlists', async () => {
    const { calls, provider } = fake(() => ({ id: 'n', name: 'x' }));
    await provider.createPlaylist('x');
    expect(calls[0]).toMatchObject({ url: '/me/playlists', method: 'POST', body: { name: 'x', public: false } });
  });

  it('stops calling while rate limited', async () => {
    const { calls, provider } = fake(() => new Response('', { status: 429, headers: { 'Retry-After': '60' } }));
    await expect(provider.getTracks('p')).rejects.toThrow('60 s');
    await expect(provider.getTracks('p')).rejects.toThrow('esperar');
    expect(calls).toHaveLength(1);
  });

  it('replaces a destination holding local files or episodes added by hand', async () => {
    const list: SmartPlaylist = {
      id: 'l', name: 'S', sourceId: 'src', targetId: 'dst', match: 'all', sort: 'source', limit: null,
      rules: [{ id: 'r', field: 'artist', op: 'contains', value: 'Soda', value2: '' }],
    };
    const extras = [raw('local', { is_local: true }), raw('ep', { type: 'episode' })];
    const { calls, provider } = fake((url) => {
      if (url.startsWith('/me/tracks')) return { total: 0, items: [] };
      if (url.startsWith('/me/playlists')) {
        return { items: ['src', 'dst'].map((id) => ({ id, name: 'S', snapshot_id: '1', items: { total: 1 } })) };
      }
      const items = url.includes('/dst/') ? [raw('a'), ...extras] : [raw('a')];
      return { items: items.map((item) => ({ item })) };
    });
    const log: string[] = [];
    await syncAll(provider, [list], { patch: () => {}, log: (entry) => log.push(entry.message) });
    expect(calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.body])).toEqual([
      ['PUT', { uris: ['spotify:track:a'] }],
    ]);
    expect(log).toEqual(['−2 quitados']);
  });
});
