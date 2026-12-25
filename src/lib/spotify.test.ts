import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyPlayHistory } from './plays';
import { createSpotifyProvider, SpotifyError, toTrack } from './spotify';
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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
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

describe('recently played', () => {
  const path = 'https://api.spotify.com/v1/me/player/recently-played?limit=50';
  const event = { played_at: '2026-01-01T00:00:00.000Z', track: raw('played') };
  const tracks = [toTrack(event.track)!, toTrack(raw('unplayed'))!];

  function setup() {
    const fetcher = vi.fn<typeof fetch>();
    let history = emptyPlayHistory();
    const save = vi.fn((next: typeof history) => { history = next; });
    const provider = createSpotifyProvider(async () => 'token', fetcher, undefined, undefined, {
      get: () => history, save,
    });
    return { provider, fetcher, save };
  }

  it('coalesces concurrent lookups and uses persisted counts in filters and sorts', async () => {
    const { provider, fetcher, save } = setup();
    fetcher.mockImplementation(async () => Response.json({ items: [event] }));
    const [, counted] = await Promise.all([
      provider.recordRecentlyPlayed(),
      provider.enrich!(tracks, [], 'playCountDesc'),
    ]);
    expect(counted.map((track) => track.playCount)).toEqual([1, 0]);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(path, expect.anything());
    await provider.recordRecentlyPlayed(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('uses zeroes and does not save when history is empty', async () => {
    const { provider, fetcher, save } = setup();
    expect(await provider.withPlayCounts!([])).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json({ items: [] }));
    expect((await provider.withPlayCounts!(tracks)).map((track) => track.playCount)).toEqual([0, 0]);
    expect(save).not.toHaveBeenCalled();
  });

  it('preserves table counts on a missing scope but does not evaluate a play-count rule', async () => {
    const { provider, fetcher, save } = setup();
    fetcher.mockResolvedValueOnce(Response.json({ items: [event] }));
    await provider.recordRecentlyPlayed();
    fetcher.mockResolvedValueOnce(Response.json({ error: { message: 'Insufficient client scope' } }, { status: 403 }));
    await expect(provider.recordRecentlyPlayed(true)).rejects.toThrow('user-read-recently-played');
    expect((await provider.withPlayCounts!(tracks)).map((track) => track.playCount)).toEqual([1, 0]);
    await expect(provider.enrich!(tracks, [{ id: 'r', field: 'playCount', op: 'after', value: '0' }]))
      .rejects.toMatchObject({ status: 403, message: expect.stringContaining('vuelve a conectar Spotify') });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledTimes(1);
  });
});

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

  it('forces a token refresh and retries one unauthorized request', async () => {
    const getToken = vi.fn(async (force?: boolean) => force ? 'fresh' : 'old');
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ id: 'user', display_name: 'User' }));
    const provider = createSpotifyProvider(getToken, fetcher);
    await expect(provider.getUser()).resolves.toEqual({ id: 'user', name: 'User' });
    expect(getToken.mock.calls).toEqual([[false], [true, 'old']]);
    expect(fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'))).toEqual(['Bearer old', 'Bearer fresh']);
  });

  it.each(['auth_expired', 'invalid_client', null] as const)('clears tokens after an auth refresh error (%s) or a second 401', async (refreshError) => {
    const storage = new Map([['ssp.tokens', JSON.stringify({ sessionKey: 'session', userId: 'user' })]]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    const getToken = vi.fn(async (force?: boolean) => {
      if (force && refreshError) throw new SpotifyError(refreshError, 'Spotify rechazó la sesión.');
      return 'token';
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 401 }));
    const provider = createSpotifyProvider(getToken, fetcher);
    await expect(provider.getUser()).rejects.toMatchObject({ code: refreshError ?? 'auth_expired', ...(refreshError === 'invalid_client' ? {} : { status: 401 }) });
    expect(JSON.parse(storage.get('ssp.tokens')!)).toMatchObject({ rejected: true, sessionKey: 'session' });
    expect(getToken.mock.calls).toEqual([[false], [true, 'token']]);
    expect(fetcher).toHaveBeenCalledTimes(refreshError ? 1 : 2);
  });

  it.each(['network', 'rate_limited'] as const)('keeps tokens when a forced refresh fails with %s', async (code) => {
    const error = new SpotifyError(code, 'Spotify no está disponible.');
    const getToken = vi.fn(async (force?: boolean) => {
      if (force) throw error;
      return 'token';
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 }));
    const removeItem = vi.fn();
    vi.stubGlobal('localStorage', { removeItem });
    const provider = createSpotifyProvider(getToken, fetcher);
    await expect(provider.getUser()).rejects.toBe(error);
    expect(removeItem).not.toHaveBeenCalled();
    expect(getToken.mock.calls).toEqual([[false], [true, 'token']]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('returns an empty Liked Songs source for an empty library and accepts empty source pages', async () => {
    const { provider } = fake(() => ({ total: 0, items: [], next: null }));
    await expect(provider.listPlaylists()).resolves.toEqual([{ id: LIKED_ID, name: 'Canciones que te gustan', total: 0 }]);
    await expect(provider.getTracks(LIKED_ID)).resolves.toEqual([]);
    await expect(provider.getTracks('empty')).resolves.toEqual([]);
  });

  it('loads more than 50 user playlists across pages', async () => {
    const playlist = (i: number) => ({ id: `p${i}`, name: `Playlist ${i}`, items: { total: i } });
    const { calls, provider } = fake((url) => {
      if (url.includes('/tracks')) return { total: 0 };
      if (url.includes('offset=50')) return { items: [playlist(50)], next: null };
      return { items: Array.from({ length: 50 }, (_, i) => playlist(i)), next: 'https://api.spotify.com/v1/me/playlists?offset=50' };
    });
    const catalog = await provider.listPlaylists();
    expect(catalog).toHaveLength(52);
    expect(catalog.at(-1)).toMatchObject({ id: 'p50', total: 50 });
    expect(calls.map((call) => call.url)).toEqual(['/me/tracks?limit=1', '/me/playlists?limit=50', '/me/playlists?offset=50']);
  });

  it('loads more than 100 playlist items across pages in order', async () => {
    const path = '/playlists/p/items';
    const { calls, provider } = fake((url) => {
      const offset = Number(new URL(url, 'https://api.spotify.com').searchParams.get('offset'));
      return {
        items: Array.from({ length: offset === 100 ? 1 : 50 }, (_, i) => ({ item: raw(String(offset + i)) })),
        next: offset < 100 ? `https://api.spotify.com/v1${path}?offset=${offset + 50}` : null,
      };
    });
    const tracks = await provider.getTracks('p');
    expect(tracks.map((track) => track.id)).toEqual(Array.from({ length: 101 }, (_, i) => String(i)));
    expect(calls).toHaveLength(3);
  });

  it('rejects a pagination cycle instead of returning a partial library', async () => {
    const { calls, provider } = fake((url) => ({
      items: [],
      next: url.includes('offset') ? '?limit=50' : '?offset=50',
    }));
    await expect(provider.getTracks('p')).rejects.toMatchObject({ code: 'api_error' });
    expect(calls).toHaveLength(2);
  });

  it('reports a malformed next-page URL as an API error', async () => {
    const { calls, provider } = fake(() => ({ items: [], next: 'https://[' }));
    await expect(provider.getTracks('p')).rejects.toMatchObject({ code: 'api_error' });
    expect(calls).toHaveLength(1);
  });

  it('chunks large incremental additions and removals in order', async () => {
    const { calls, provider } = fake(() => ({}));
    const added = Array.from({ length: 201 }, (_, i) => `spotify:track:a${i}`);
    const removed = Array.from({ length: 125 }, (_, i) => `spotify:track:r${i}`);
    await provider.writePlaylist('p', { strategy: 'incremental', added, removed }, []);
    expect(calls.map(({ method, body }) => [method, (body.uris ?? body.items).length])).toEqual([
      ['DELETE', 100], ['DELETE', 25], ['POST', 100], ['POST', 100], ['POST', 1],
    ]);
    expect(calls.filter((call) => call.method === 'DELETE').flatMap((call) => call.body.items.map((item: { uri: string }) => item.uri))).toEqual(removed);
    expect(calls.filter((call) => call.method === 'POST').flatMap((call) => call.body.uris)).toEqual(added);
  });

  it.each([
    ['15', 15],
    ['Thu, 01 Jan 2026 00:00:20 GMT', 20],
    [null, 30],
    ['invalid', 30],
  ])('honors Retry-After %j, suppresses calls, and recovers', async (header, seconds) => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    vi.useFakeTimers();
    vi.setSystemTime(now);
    let throttled = true;
    const { calls, provider } = fake(() => throttled
      ? new Response(null, { status: 429, headers: header === null ? {} : { 'Retry-After': header } })
      : { items: [{ item: raw('track') }], next: null });
    await expect(provider.getTracks('p')).rejects.toMatchObject({ code: 'rate_limited', status: 429, retryAfterSec: seconds });
    throttled = false;
    vi.setSystemTime(now + (seconds - 1) * 1000);
    await expect(provider.getTracks('p')).rejects.toMatchObject({ code: 'rate_limited', retryAfterSec: 1 });
    expect(calls).toHaveLength(1);
    vi.setSystemTime(now + seconds * 1000);
    await expect(provider.getTracks('p')).resolves.toMatchObject([{ id: 'track' }]);
    expect(calls).toHaveLength(2);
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

describe('data for genre and top tracks rules', () => {
  const tracks = [toTrack(raw('a', { artists: [{ id: 'soda', name: 'Soda Stereo' }] }))!, toTrack(raw('b'))!];
  const rule = (field: 'topTracks' | 'genre', value: string) => ({ id: field + value, field, op: 'is' as const, value });

  it('asks only for what the rules use, once per top tracks period', async () => {
    const { calls, provider } = fake(() => ({ items: [raw('b')] }));
    expect(await provider.enrich!(tracks, [{ id: 'r', field: 'artist', op: 'is', value: 'x' }])).toBe(tracks);
    expect(calls).toHaveLength(0);
    const enriched = await provider.enrich!(tracks, [rule('topTracks', 'short_term')]);
    expect(enriched.map((t) => t.topRanges)).toEqual([[], ['short_term']]);
    await provider.enrich!(tracks, [rule('topTracks', 'short_term')]);
    expect(calls.map((c) => c.url)).toEqual(['/me/top/tracks?time_range=short_term&limit=50']);
  });

  it('adds the genres of every artist', async () => {
    const lookup = vi.fn(async () => new Map([['soda', ['rock argentino']]]));
    const provider = createSpotifyProvider(async () => 'token', fetch, () => {}, lookup);
    const enriched = await provider.enrich!(tracks, [rule('genre', 'rock argentino')]);
    expect(lookup).toHaveBeenCalledWith(new Map([['soda', 'Soda Stereo']]));
    expect(enriched.map((t) => t.genres)).toEqual([['rock argentino'], []]);
  });

  it('asks to reconnect when the session lacks the top tracks permission', async () => {
    const { provider } = fake(() => new Response('{"error":{"message":"Insufficient client scope"}}', { status: 403 }));
    await expect(provider.enrich!(tracks, [rule('topTracks', 'long_term')])).rejects.toThrow('vuelve a conectar Spotify');
  });

  it('writes nothing when the genres cannot be looked up', async () => {
    const { calls, provider } = fake((url) =>
      url.startsWith('/me/tracks') ? { total: 0, items: [], next: null } : { items: [], next: null });
    provider.enrich = async () => { throw new SpotifyError('api_error', 'MusicBrainz no responde'); };
    const list: SmartPlaylist = { id: 's', name: 'S', sourceId: LIKED_ID, match: 'all', sort: 'source', limit: null, rules: [rule('genre', 'rock')] };
    const patch = vi.fn();
    await syncAll(provider, [list], { patch, log: () => {} });
    expect(patch).toHaveBeenCalledWith('s', { error: 'MusicBrainz no responde' });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });
});
