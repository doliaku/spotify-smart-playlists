import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  compressJpeg, eraLabel, MAX_COVER_BYTES, pickArtwork, readCover, searchPhotos, suggestedSearch, uploadCovers, writeCover,
} from './cover';
import { SpotifyError } from './errors';
import { createSpotifyProvider, toTrack } from './spotify';
import type { Rule, SmartPlaylist, Track } from './types';

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

const track = (patch: Partial<Track>): Track => ({
  id: 'x', uri: 'x', title: 'x', artists: ['A'], artistIds: ['a'], album: 'x', year: 1986, durationMs: 1, popularity: null, ...patch,
});
const rule = (patch: Partial<Rule>): Rule => ({ id: 'r', field: 'year', op: 'between', value: '1980', value2: '1989', ...patch });
const jpeg = (length: number) => `data:image/jpeg;base64,${'a'.repeat(length)}`;

describe('cover size limit', () => {
  it('lowers quality and then size until the Base64 body fits', () => {
    const tried: [number, number][] = [];
    const url = compressJpeg((size) => (quality) => {
      tried.push([size, quality]);
      return jpeg(size === 640 ? MAX_COVER_BYTES + 1 : MAX_COVER_BYTES);
    });
    expect(url).toBe(jpeg(MAX_COVER_BYTES));
    expect(tried.at(-1)).toEqual([480, 0.92]);
    expect(tried).toHaveLength(7);
  });

  it('fails instead of returning an image over the limit', () => {
    expect(() => compressJpeg(() => () => jpeg(MAX_COVER_BYTES + 1))).toThrow('256 KB');
  });
});

describe('cover text and artwork', () => {
  it('takes the era from the year rules, else from the tracks', () => {
    const tracks = [track({ year: 1984 }), track({ year: 1991 }), track({ year: null })];
    expect(eraLabel({ match: 'all', rules: [rule({})] }, tracks)).toBe('Años 80');
    expect(eraLabel({ match: 'all', rules: [rule({ op: 'equals', value: '1986' })] }, tracks)).toBe('1986');
    expect(eraLabel({ match: 'all', rules: [rule({ op: 'after' })] }, tracks)).toBe('1984–1991');
    expect(eraLabel({ match: 'any', rules: [rule({}), rule({ field: 'artist' })] }, tracks)).toBe('1984–1991');
    expect(eraLabel({ match: 'all', rules: [] }, [])).toBe('');
  });

  it('suggests the artist, then the genre, then the name', () => {
    const artist = rule({ field: 'artist', op: 'contains', value: 'Metallica' });
    const genre = rule({ field: 'genre', op: 'contains', value: 'metal' });
    expect(suggestedSearch({ name: 'Mía', rules: [genre, artist] })).toBe('Metallica');
    expect(suggestedSearch({ name: 'Mía', rules: [{ id: 'g', match: 'all', rules: [genre] }] })).toBe('metal');
    expect(suggestedSearch({ name: 'Mía', rules: [{ ...artist, op: 'isNot' }] })).toBe('Mía');
  });

  it('uses the artist photo for a single artist, otherwise four distinct album covers or one', async () => {
    const tracks = ['1', '1', '2', '3', '4', '5'].map((n) => track({ albumImageUrl: n }));
    const artistImage = vi.fn(async () => 'photo');
    expect(await pickArtwork(tracks, artistImage)).toEqual(['photo']);
    expect(await pickArtwork(tracks, async () => { throw new Error('no'); })).toEqual(['1', '2', '3', '4']);
    expect(await pickArtwork([...tracks, track({ artistIds: ['b'] })], artistImage)).toEqual(['1', '2', '3', '4']);
    expect(await pickArtwork(tracks.slice(0, 3))).toEqual(['1']);
    expect(await pickArtwork([])).toEqual([]);
    expect(artistImage).toHaveBeenCalledTimes(1);
  });

  it('keeps the album image of a Spotify track', () => {
    const raw = { type: 'track', id: 'a', artists: [], album: { images: [{ url: 'big' }, { url: 'small' }] } };
    expect(toTrack(raw)?.albumImageUrl).toBe('big');
  });
});

describe('Wikimedia search', () => {
  it('asks for CORS photos and keeps four usable results in order', async () => {
    const page = (index: number, mime = 'image/jpeg') => ({
      index, title: `File:Foto ${index}.jpg`, imageinfo: [{ mime, thumburl: `t${index}`, descriptionurl: `d${index}` }],
    });
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ query: { pages: { a: page(2), b: page(1), c: page(3, 'image/gif'), d: page(4), e: page(5), f: page(6) } } }));
    const photos = await searchPhotos('rock & roll', fetcher);
    expect(photos.map((p) => p.url)).toEqual(['t1', 't2', 't4', 't5']);
    expect(photos[0]).toEqual({ url: 't1', title: 'Foto 1', page: 'd1' });
    const url = new URL(String(fetcher.mock.calls[0][0]));
    expect(url.searchParams.get('origin')).toBe('*');
    expect(url.searchParams.get('gsrsearch')).toBe('rock & roll filetype:bitmap');
  });

  it('reports a busy search instead of showing no results', async () => {
    await expect(searchPhotos('x', async () => Response.json({ error: { code: 'busy' } }))).rejects.toThrow('Wikimedia');
    await expect(searchPhotos('x', async () => Response.json({}))).resolves.toEqual([]);
  });
});

describe('cover upload', () => {
  const list = { id: 'l', name: 'Metallica', targetId: 'p1' } as SmartPlaylist;

  it('PUTs the bare Base64 as image/jpeg', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 202 }));
    await createSpotifyProvider(async () => 'token', fetcher).uploadCover!('p1', 'QUJD');
    expect(fetcher).toHaveBeenCalledWith('https://api.spotify.com/v1/playlists/p1/images', {
      method: 'PUT', headers: { Authorization: 'Bearer token', 'Content-Type': 'image/jpeg' }, body: 'QUJD',
    });
  });

  it.each([401, 403])('asks to reconnect on %i without closing the session', async (status) => {
    const invalidate = vi.fn();
    const provider = createSpotifyProvider(async () => 'token', async () => new Response(null, { status }), invalidate);
    await expect(provider.uploadCover!('p1', 'QUJD')).rejects.toMatchObject({ status: 403, message: expect.stringContaining('Desconectar') });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('waits for the playlist, uploads once, and again only for a new image or playlist', async () => {
    writeCover('l', { mode: 'auto', image: jpeg(4) });
    const uploadCover = vi.fn(async () => {});
    const attempted = new Set<string>();
    expect(await uploadCovers([{ ...list, targetId: undefined }], { uploadCover }, 's', attempted)).toBeUndefined();
    expect(await uploadCovers([list], { uploadCover }, 's', attempted)).toBe('');
    writeCover('l', { mode: 'auto', image: jpeg(4) });
    expect(await uploadCovers([list], { uploadCover }, 's', attempted)).toBeUndefined();
    expect(uploadCover).toHaveBeenCalledExactlyOnceWith('p1', 'aaaa');
    await uploadCovers([{ ...list, targetId: 'p2' }], { uploadCover }, 's', attempted);
    writeCover('l', { mode: 'upload', image: jpeg(8) });
    await uploadCovers([{ ...list, targetId: 'p2' }], { uploadCover }, 's', attempted);
    expect(uploadCover).toHaveBeenCalledTimes(3);
  });

  it('keeps the cover pending after a failure; a missing scope waits for a new sign-in', async () => {
    writeCover('l', { mode: 'auto', image: jpeg(4) });
    const uploadCover = vi.fn(async () => { throw new SpotifyError('api_error', 'Sin permiso.', undefined, 403); });
    const attempted = new Set<string>();
    expect(await uploadCovers([list], { uploadCover }, 's', attempted)).toContain('Sin permiso.');
    await uploadCovers([list], { uploadCover }, 's', attempted);
    expect(uploadCover).toHaveBeenCalledTimes(1);
    await uploadCovers([list], { uploadCover }, 'new', attempted);
    expect(uploadCover).toHaveBeenCalledTimes(2);
    expect(readCover('l')?.uploadedTo).toBeUndefined();
  });
});
