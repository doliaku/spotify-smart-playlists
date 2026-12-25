import { describe, expect, it, vi } from 'vitest';
import { createGenreLookup } from './genres';

const link = (spotify: string, mbid: string) => ({
  resource: `https://open.spotify.com/artist/${spotify}`,
  relations: [{ artist: { id: mbid } }],
});

function fake(routes: (url: URL) => unknown) {
  const calls: URL[] = [];
  const fetcher = vi.fn(async (input: string) => {
    const url = new URL(input);
    calls.push(url);
    const result = routes(url);
    return result instanceof Response ? result : Response.json(result);
  });
  return { calls, lookup: createGenreLookup(fetcher as unknown as typeof fetch, 0) };
}

const artists = new Map([['a', 'Metallica'], ['b', 'Unlinked'], ['c', 'Homonym']]);

describe('createGenreLookup', () => {
  it('follows the Spotify link, drops noise, matches the rest by unique name and remembers', async () => {
    const { calls, lookup } = fake((url) => {
      if (url.pathname === '/ws/2/url') return { urls: [link('a', 'm1')] };
      if (url.searchParams.get('query')!.startsWith('arid:')) {
        return { artists: [{ id: 'm1', name: 'Metallica', tags: [{ name: 'thrash metal', count: 60 }, { name: 'metal', count: 30 }, { name: 'seen live', count: 1 }, { name: 'crap', count: -6 }] }] };
      }
      return {
        artists: [
          { id: 'u', name: 'unlinked', tags: [{ name: 'cumbia', count: 1 }] },
          { id: 'h1', name: 'Homonym', tags: [{ name: 'pop', count: 1 }] },
          { id: 'h2', name: 'Homonym', tags: [{ name: 'jazz', count: 1 }] },
        ],
      };
    });
    const expected = new Map([['a', ['thrash metal', 'metal']], ['b', ['cumbia']], ['c', []]]);
    expect(await lookup(artists)).toEqual(expected);
    expect(calls).toHaveLength(3);
    expect(await lookup(artists)).toEqual(expected);
    expect(calls).toHaveLength(3);
  });

  it('answers known artists without waiting for a slow lookup, most voted genre first', async () => {
    let release!: () => void;
    const stuck = new Promise<void>((resolve) => { release = resolve; });
    const fetcher = vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.search.includes('slow')) await stuck;
      if (url.pathname === '/ws/2/url') return Response.json(link(url.search.includes('slow') ? 'slow' : 'a', 'm1'));
      return Response.json({ artists: [{ id: 'm1', name: 'X', tags: [{ name: 'rock', count: 2 }, { name: 'metal', count: 9 }] }] });
    });
    const lookup = createGenreLookup(fetcher as unknown as typeof fetch, 0);
    await lookup(new Map([['a', 'X']]));
    const slow = lookup(new Map([['slow', 'S']]));
    expect(await lookup(new Map([['a', 'X']]))).toEqual(new Map([['a', ['metal', 'rock']]]));
    release();
    await slow;
  });

  it('accepts the answer for a single resource and an unknown one', async () => {
    const one = fake((url) =>
      url.pathname === '/ws/2/url' ? link('a', 'm1') : { artists: [{ id: 'm1', name: 'X', tags: [{ name: 'rock', count: 2 }] }] });
    expect(await one.lookup(new Map([['a', 'X']]))).toEqual(new Map([['a', ['rock']]]));
    const none = fake((url) => (url.pathname === '/ws/2/url' ? new Response('{}', { status: 404 }) : { artists: [] }));
    expect(await none.lookup(new Map([['a', 'X']]))).toEqual(new Map([['a', []]]));
  });

  it('retries while MusicBrainz is busy, then fails without remembering an empty answer', async () => {
    let busy = 2;
    const retried = fake((url) => (busy-- > 0 ? new Response('busy', { status: 503 }) : url.pathname === '/ws/2/url' ? { urls: [] } : { artists: [] }));
    await expect(retried.lookup(new Map([['a', 'X']]))).resolves.toEqual(new Map([['a', []]]));

    let down = true;
    const failed = fake((url) =>
      down ? new Response('busy', { status: 503 }) : url.pathname === '/ws/2/url' ? link('a', 'm1') : { artists: [{ id: 'm1', name: 'X', tags: [{ name: 'rock', count: 1 }] }] });
    await expect(failed.lookup(new Map([['a', 'X']]))).rejects.toThrow('MusicBrainz no responde');
    down = false;
    await expect(failed.lookup(new Map([['a', 'X']]))).resolves.toEqual(new Map([['a', ['rock']]]));
  });
});

describe('kept and progressive genres', () => {
  const respond = vi.fn(async (input: Parameters<typeof fetch>[0]) => new Response(JSON.stringify(
    String(input).includes('/url?')
      ? { urls: [] }
      : { artists: [...decodeURIComponent(String(input)).matchAll(/artist:"(\w+)"/g)].map(([, name]) => ({ id: name, name, tags: [{ name: 'rock', count: 1 }] })) },
  )));
  const artists = new Map(Array.from({ length: 15 }, (_, i) => [`id${i}`, `Band${i}`]));

  it('reports answers as they arrive and remembers them for 30 days', async () => {
    let entries: Record<string, [number, string[]]> = {};
    const store = { load: () => entries, save: (next: typeof entries) => { entries = { ...next }; } };
    const sizes: number[] = [];
    await createGenreLookup(respond, 0, store)(artists, (known) => sizes.push(known.size));
    expect(sizes).toEqual([0, 10, 15]);

    respond.mockClear();
    expect((await createGenreLookup(respond, 0, store)(artists)).get('id3')).toEqual(['rock']);
    expect(respond).not.toHaveBeenCalled();

    entries = Object.fromEntries(Object.entries(entries).map(([id, [, genres]]) => [id, [Date.now() - 31 * 86_400_000, genres]]));
    await createGenreLookup(respond, 0, store)(artists);
    expect(respond).toHaveBeenCalled();
  });
});
