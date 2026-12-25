import { SpotifyError } from './errors';
import { normalize } from './rules';

// Spotify no longer sends artist genres, so they come from MusicBrainz.
const API = 'https://musicbrainz.org/ws/2';
const USER_AGENT = 'spotify-smart-playlists/1.0 (https://github.com/doliaku/spotify-smart-playlists)';
const ATTEMPTS = 15;

export type GenreLookup = (artists: Map<string, string>) => Promise<Map<string, string[]>>;

interface MbArtist {
  id: string;
  name: string;
  tags?: { name: string; count: number }[];
}

const spotifyUrl = (id: string) => `https://open.spotify.com/artist/${id}`;
const quote = (name: string) => `artist:"${name.replace(/[\\"]/g, '\\$&')}"`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const chunks = <T>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** Tags are voted by users: the rarely voted ones are mostly noise. */
function genresOf(artist: MbArtist | undefined): string[] {
  const tags = artist?.tags ?? [];
  const minimum = Math.max(1, ...tags.map((tag) => tag.count / 10));
  return tags.filter((tag) => tag.count >= minimum).sort((a, b) => b.count - a.count).map((tag) => tag.name);
}

/** Looks up genres by Spotify artist id (mapped to their name), remembering every answer. */
export function createGenreLookup(fetcher: typeof fetch, gapMs = 1100): GenreLookup {
  const known = new Map<string, string[]>();
  let next = 0;
  let queue: Promise<unknown> = Promise.resolve();

  /** MusicBrainz allows one request per second and often answers 503 when busy. */
  async function get(path: string): Promise<any> {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      await sleep(Math.max(0, next - Date.now()));
      next = Date.now() + gapMs;
      const response = await fetcher(`${API}${path}`, {
        headers: typeof window === 'undefined' ? { 'User-Agent': USER_AGENT } : {},
      }).catch(() => null);
      if (response?.status === 404) return {};
      const data = response?.ok ? await response.json().catch(() => null) : null;
      if (data) return data;
    }
    throw new SpotifyError('api_error', 'No se pudieron consultar los géneros: MusicBrainz no responde. Vuelve a intentar en unos minutos.');
  }

  const search = (query: string): Promise<{ artists?: MbArtist[] }> =>
    get(`/artist?fmt=json&limit=100&query=${encodeURIComponent(query)}`);

  async function load(missing: [string, string][]) {
    for (const batch of chunks(missing, 100)) {
      const resources = batch.map(([id]) => `resource=${encodeURIComponent(spotifyUrl(id))}`).join('&');
      const data = await get(`/url?${resources}&inc=artist-rels&fmt=json`);
      // A single resource comes back on its own, not in a list.
      const urls: any[] = data.urls ?? (data.resource ? [data] : []);
      const linked = new Map<string, string>(
        urls.flatMap((url) => {
          const mbid = url.relations?.find((r: any) => r.artist)?.artist.id;
          return mbid ? [[url.resource, mbid]] : [];
        }),
      );
      const mbids = [...new Set(linked.values())];
      if (mbids.length) {
        const found = new Map((await search(`arid:(${mbids.join(' OR ')})`)).artists?.map((a) => [a.id, a]));
        for (const [id] of batch) {
          const mbid = linked.get(spotifyUrl(id));
          if (mbid) known.set(id, genresOf(found.get(mbid)));
        }
      }
      // Artists without a Spotify link are matched by name, only when no other artist shares it.
      for (const unlinked of chunks(batch.filter(([id]) => !linked.has(spotifyUrl(id))), 10)) {
        const { artists = [] } = await search(unlinked.map(([, name]) => quote(name)).join(' OR '));
        for (const [id, name] of unlinked) {
          const same = artists.filter((a) => normalize(a.name) === normalize(name));
          known.set(id, genresOf(same.length === 1 ? same[0] : undefined));
        }
      }
    }
  }

  return (artists) => {
    const answer = () => new Map([...artists.keys()].map((id) => [id, known.get(id) ?? []]));
    // Nothing to ask: don't wait behind a slow lookup.
    if ([...artists.keys()].every((id) => known.has(id))) return Promise.resolve(answer());
    const result = queue.then(async () => {
      await load([...artists].filter(([id]) => !known.has(id)));
      return answer();
    });
    queue = result.catch(() => {});
    return result;
  };
}
