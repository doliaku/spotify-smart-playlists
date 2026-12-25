import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pacedFetch } from './pacing';

const url = 'https://api.spotify.com/v1/me';
const limited = (seconds: string) => new Response('', { status: 429, headers: { 'Retry-After': seconds } });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('paced Spotify requests', () => {
  it('lets a short burst through and spaces out the rest', async () => {
    const start = Date.now();
    const times: number[] = [];
    const paced = pacedFetch(async () => (times.push(Date.now() - start), new Response('{}')), 3, 100);
    const all = Promise.all(Array.from({ length: 6 }, () => paced(url)));
    await vi.runAllTimersAsync();
    await all;
    expect(times).toEqual([0, 0, 0, 100, 200, 300]);
  });

  it('waits what Spotify asks and sends a read again, holding the others back', async () => {
    const start = Date.now();
    const times: number[] = [];
    const paced = pacedFetch(async () => (times.push(Date.now() - start), times.length === 1 ? limited('9') : new Response('{}')), 1, 100);
    const first = paced(url);
    const second = paced(url);
    await vi.runAllTimersAsync();
    expect([(await first).status, (await second).status]).toEqual([200, 200]);
    expect(times).toHaveLength(3);
    expect(Math.min(...times.slice(1))).toBeGreaterThanOrEqual(9000);
  });

  it('returns a rate limit it should not wait out: a write, a long wait or a repeated one', async () => {
    const fetcher = vi.fn(async () => limited('1'));
    const paced = pacedFetch(fetcher);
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
    const paced = pacedFetch(fetcher, 1, 60_000);
    await paced('https://musicbrainz.org/ws/2/artist');
    await paced('https://musicbrainz.org/ws/2/artist');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
