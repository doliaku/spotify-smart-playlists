import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pacedFetch, type Cooldown } from './pacing';

const url = 'https://api.spotify.com/v1/me';
const limited = (seconds: string) => new Response('', { status: 429, headers: { 'Retry-After': seconds } });

/** What the browser would keep between page loads. */
function kept() {
  const paths = new Map<string, Cooldown>();
  return {
    get: (path: string) => paths.get(path),
    set: (path: string, next?: Cooldown) => void (next ? paths.set(path, next) : paths.delete(path)),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('paced Spotify requests', () => {
  it('lets a short burst through and spaces out the rest', async () => {
    const start = Date.now();
    const times: number[] = [];
    const paced = pacedFetch(async () => (times.push(Date.now() - start), new Response('{}')), 3, 100, kept());
    const all = Promise.all(Array.from({ length: 6 }, () => paced(url)));
    await vi.runAllTimersAsync();
    await all;
    expect(times).toEqual([0, 0, 0, 100, 200, 300]);
  });

  it('waits what Spotify asks and sends a read again, holding the others back', async () => {
    const start = Date.now();
    const times: number[] = [];
    const paced = pacedFetch(async () => (times.push(Date.now() - start), times.length === 1 ? limited('9') : new Response('{}')), 1, 100, kept());
    const first = paced(url);
    const second = paced(url);
    await vi.runAllTimersAsync();
    expect([(await first).status, (await second).status]).toEqual([200, 200]);
    expect(times).toHaveLength(3);
    expect(Math.min(...times.slice(1))).toBeGreaterThanOrEqual(9000);
  });

  it('returns a rate limit it should not wait out: a write, a long wait or a repeated one', async () => {
    const fetcher = vi.fn(async () => limited('1'));
    const paced = pacedFetch(fetcher, 5, 250, kept());
    const write = paced(url, { method: 'POST' });
    await vi.runAllTimersAsync();
    expect((await write).status).toBe(429);
    expect(fetcher).toHaveBeenCalledTimes(1);

    const read = paced(url);
    await vi.runAllTimersAsync();
    expect((await read).status).toBe(429);
    expect(fetcher).toHaveBeenCalledTimes(4);

    fetcher.mockImplementation(async () => limited('600'));
    const long = paced(url);
    await vi.runAllTimersAsync();
    expect((await long).status).toBe(429);
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it('does not delay other services', async () => {
    const fetcher = vi.fn(async () => new Response('{}'));
    const paced = pacedFetch(fetcher, 1, 60_000, kept());
    await paced('https://musicbrainz.org/ws/2/artist');
    await paced('https://musicbrainz.org/ws/2/artist');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not ask again during a long wait, even after reloading the page', async () => {
    const store = kept();
    const fetcher = vi.fn(async () => limited('3600'));
    await pacedFetch(fetcher, 5, 250, store)(url);
    const reloaded = await pacedFetch(fetcher, 5, 250, store)(url);
    expect([reloaded.status, reloaded.headers.get('Retry-After')]).toEqual([429, '3600']);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(store.get('/me')).toMatchObject({ path: '/me', told: true });
  });

  it('waits longer each time when the browser cannot read how long', async () => {
    const store = kept();
    const fetcher = vi.fn(async () => new Response('', { status: 429 }));
    const paced = pacedFetch(fetcher, 5, 250, store);
    const waits: string[] = [];
    for (let i = 0; i < 7; i++) {
      const [first, second] = [await paced(url), await paced(url)];
      expect(second.status).toBe(429);
      waits.push(first.headers.get('Retry-After')!);
      await vi.advanceTimersByTimeAsync(Number(waits[i]) * 1000);
    }
    expect(waits).toEqual(['30', '60', '120', '240', '480', '600', '600']);
    expect(fetcher).toHaveBeenCalledTimes(7);

    fetcher.mockImplementation(async () => new Response('{}'));
    expect((await paced(url)).status).toBe(200);
    expect(store.get('/me')).toBeUndefined();
  });

  it('keeps asking the endpoints that were not limited', async () => {
    const fetcher = vi.fn(async (input: Parameters<typeof fetch>[0]) =>
      (String(input).includes('/me/playlists') ? limited('3600') : new Response('{}')));
    const paced = pacedFetch(fetcher, 5, 250, kept());
    expect((await paced(`${url}/playlists?limit=50`)).status).toBe(429);
    expect((await paced(`${url}/tracks`)).status).toBe(200);
    expect((await paced(`${url}/playlists?limit=50&offset=50`)).status).toBe(429);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
