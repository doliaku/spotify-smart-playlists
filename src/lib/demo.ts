import { evaluate } from './rules';
import { LIKED_ID, type ModeData, type MusicProvider, type SmartPlaylist, type TopRange, type Track } from './types';

export interface DemoLibrary {
  catalog: Track[];
  playlists: { id: string; name: string; trackIds: string[]; added?: Record<string, string>; managed?: boolean }[];
}

type Row = [title: string, artist: string, album: string, year: number, duration: string, popularity: number];

const rows: Row[] = [
  ['De música ligera', 'Soda Stereo', 'Canción animal', 1990, '3:33', 82],
  ['En la ciudad de la furia', 'Soda Stereo', 'Doble vida', 1988, '5:46', 74],
  ['Persiana americana', 'Soda Stereo', 'Signos', 1986, '4:52', 76],
  ['Cuando pase el temblor', 'Soda Stereo', 'Nada personal', 1985, '3:47', 68],
  ['Trátame suavemente', 'Soda Stereo', 'Soda Stereo', 1984, '3:22', 66],
  ['Primavera 0', 'Soda Stereo', 'Dynamo', 1992, '4:51', 55],
  ['Zoom', 'Soda Stereo', 'Sueño Stereo', 1995, '4:04', 61],
  ['Crimen', 'Gustavo Cerati', 'Ahí vamos', 2006, '3:50', 77],
  ['No me dejan salir', 'Charly García', 'Clics modernos', 1983, '3:34', 58],
  ['Nos siguen pegando abajo', 'Charly García', 'Clics modernos', 1983, '3:29', 63],
  ['Demoliendo hoteles', 'Charly García', 'Piano bar', 1984, '2:19', 67],
  ['Yendo de la cama al living', 'Charly García', 'Yendo de la cama al living', 1982, '4:07', 56],
  ['Cerca de la revolución', 'Charly García', 'Piano bar', 1984, '4:26', 49],
  ['Chipi chipi', 'Charly García', 'La hija de la lágrima', 1994, '3:54', 41],
  ['Seminare', 'Serú Girán', 'Serú Girán', 1978, '3:36', 62],
  ['Muchacha (Ojos de papel)', 'Almendra', 'Almendra', 1969, '3:07', 64],
  ['Creep', 'Radiohead', 'Pablo Honey', 1993, '3:58', 88],
  ['Fake Plastic Trees', 'Radiohead', 'The Bends', 1995, '4:50', 72],
  ['High and Dry', 'Radiohead', 'The Bends', 1995, '4:17', 70],
  ['Karma Police', 'Radiohead', 'OK Computer', 1997, '4:21', 79],
  ['No Surprises', 'Radiohead', 'OK Computer', 1997, '3:48', 81],
  ['Idioteque', 'Radiohead', 'Kid A', 2000, '5:09', 65],
  ['Weird Fishes / Arpeggi', 'Radiohead', 'In Rainbows', 2007, '5:18', 75],
  ['Burn the Witch', 'Radiohead', 'A Moon Shaped Pool', 2016, '3:40', 54],
  ['Time', 'Pink Floyd', 'The Dark Side of the Moon', 1973, '6:53', 78],
  ['Money', 'Pink Floyd', 'The Dark Side of the Moon', 1973, '6:22', 76],
  ['Wish You Were Here', 'Pink Floyd', 'Wish You Were Here', 1975, '5:34', 84],
  ['Comfortably Numb', 'Pink Floyd', 'The Wall', 1979, '6:22', 80],
  ['Learning to Fly', 'Pink Floyd', 'A Momentary Lapse of Reason', 1987, '4:49', 57],
  ['505', 'Arctic Monkeys', 'Favourite Worst Nightmare', 2007, '4:13', 86],
  ['Fluorescent Adolescent', 'Arctic Monkeys', 'Favourite Worst Nightmare', 2007, '2:57', 77],
  ['Do I Wanna Know?', 'Arctic Monkeys', 'AM', 2013, '4:32', 89],
  ['R U Mine?', 'Arctic Monkeys', 'AM', 2013, '3:21', 79],
  ['Body Paint', 'Arctic Monkeys', 'The Car', 2022, '4:50', 60],
  ['Around the World', 'Daft Punk', 'Homework', 1997, '7:09', 71],
  ['One More Time', 'Daft Punk', 'Discovery', 2001, '5:20', 83],
  ['Digital Love', 'Daft Punk', 'Discovery', 2001, '4:58', 73],
  ['Get Lucky', 'Daft Punk', 'Random Access Memories', 2013, '6:09', 80],
  ['Instant Crush', 'Daft Punk', 'Random Access Memories', 2013, '5:37', 82],
];

const DEMO_GENRES: Record<string, string[]> = {
  'Soda Stereo': ['rock argentino', 'rock en español', 'new wave', 'alternative rock'],
  'Gustavo Cerati': ['rock argentino', 'rock en español', 'alternative rock'],
  'Charly García': ['rock argentino', 'rock en español', 'pop rock'],
  'Serú Girán': ['rock argentino', 'rock en español', 'progressive rock'],
  Almendra: ['rock argentino', 'rock en español', 'psychedelic rock'],
  Radiohead: ['alternative rock', 'britpop', 'art rock'],
  'Pink Floyd': ['rock', 'progressive rock', 'psychedelic rock'],
  'Arctic Monkeys': ['indie rock', 'britpop', 'garage rock'],
  'Daft Punk': ['electronic', 'house', 'french house'],
  Metallica: ['metal', 'thrash metal', 'heavy metal'],
};

const catalog: Track[] = rows.map(([title, artist, album, year, duration, popularity], i) => {
  const [m, s] = duration.split(':').map(Number);
  const id = `demo-${i + 1}`;
  return { id, uri: `demo:track:${id}`, title, artists: [artist], album, year, durationMs: (m * 60 + s) * 1000, popularity };
});

const ids = (...titles: string[]) => titles.map((title) => catalog.find((t) => t.title === title)!.id);

const DEMO_TOP: Record<TopRange, string[]> = {
  short_term: ids('505', 'Do I Wanna Know?', 'Instant Crush', 'De música ligera', 'Body Paint', 'Crimen'),
  medium_term: ids('De música ligera', 'Persiana americana', 'Karma Police', 'Get Lucky', 'Demoliendo hoteles', '505'),
  long_term: ids('De música ligera', 'Wish You Were Here', 'Creep', 'Time', 'Seminare', 'En la ciudad de la furia'),
};

const DAY_MS = 86_400_000;

/** Spreads the sample additions over the past months, following each list's order. */
function withDates(playlists: DemoLibrary['playlists'], now: Date): DemoLibrary['playlists'] {
  return playlists.map((p) => ({
    ...p,
    added: Object.fromEntries(
      p.trackIds.map((id, i) => {
        const age = p.id === LIKED_ID ? i : p.trackIds.length - 1 - i;
        return [id, new Date(now.getTime() - (3 + age * 11) * DAY_MS).toISOString()];
      }),
    ),
  }));
}

export function demoTracks(library: DemoLibrary, playlistId: string): Track[] {
  const playlist = library.playlists.find((p) => p.id === playlistId);
  if (!playlist) throw new Error('No se encontró la playlist.');
  const byId = new Map(library.catalog.map((t) => [t.id, t]));
  // Derived on read, so libraries already saved in the browser get them too.
  return playlist.trackIds.map((id) => {
    const track = byId.get(id)!;
    const catalogIndex = Number(id.slice('demo-'.length));
    return {
      ...track,
      playCount: Number.isSafeInteger(catalogIndex) && catalogIndex > 0 ? (catalogIndex * 13) % 31 : 0,
      genres: [...new Set(track.artists.flatMap((artist) => DEMO_GENRES[artist] ?? []))],
      topRanges: (Object.keys(DEMO_TOP) as TopRange[]).filter((range) => DEMO_TOP[range].includes(id)),
      addedAt: playlist.added?.[id] ?? null,
    };
  });
}

/** Some catalog tracks are deliberately left out of every list so they can be added while trying the demo. */
export const createDemoLibrary = (now = new Date()): DemoLibrary => ({
  catalog: structuredClone(catalog),
  playlists: withDates([
    {
      id: LIKED_ID,
      name: 'Canciones que te gustan',
      trackIds: ids(
        'De música ligera', 'Persiana americana', 'En la ciudad de la furia', 'Zoom', 'Demoliendo hoteles',
        'Nos siguen pegando abajo', 'Seminare', 'Creep', 'Karma Police', 'Weird Fishes / Arpeggi', 'Time',
        'Wish You Were Here', 'Comfortably Numb', '505', 'Do I Wanna Know?', 'One More Time', 'Get Lucky', 'Crimen',
      ),
    },
    {
      id: 'demo-rock-nacional',
      name: 'Rock en español',
      trackIds: ids(
        'De música ligera', 'Cuando pase el temblor', 'Trátame suavemente', 'No me dejan salir',
        'Yendo de la cama al living', 'Muchacha (Ojos de papel)', 'Seminare', 'Crimen', 'Chipi chipi',
      ),
    },
    {
      id: 'demo-indie',
      name: 'Alternativo y britpop',
      trackIds: ids(
        'Creep', 'Fake Plastic Trees', 'Karma Police', 'No Surprises', 'Idioteque', 'Burn the Witch', '505',
        'Fluorescent Adolescent', 'R U Mine?',
      ),
    },
    {
      id: 'demo-ruta',
      name: 'Mix para la ruta',
      trackIds: ids('Money', 'Around the World', 'Digital Love', 'Do I Wanna Know?', 'Persiana americana'),
    },
  ], now),
});

export const createDemoData = (): ModeData => ({
  log: [],
  smartPlaylists: [
    {
      id: 'sample-soda-80',
      name: 'Soda Stereo de los 80',
      sourceId: LIKED_ID,
      match: 'all',
      rules: [
        { id: 'r1', field: 'artist', op: 'is', value: 'Soda Stereo' },
        { id: 'r2', field: 'year', op: 'between', value: '1980', value2: '1989' },
      ],
      sort: 'yearAsc',
      limit: null,
    },
    {
      id: 'sample-radiohead',
      name: 'Radiohead noventoso',
      sourceId: 'demo-indie',
      match: 'all',
      rules: [
        { id: 'r1', field: 'artist', op: 'is', value: 'Radiohead' },
        { id: 'r2', field: 'year', op: 'before', value: '2000' },
      ],
      sort: 'source',
      limit: null,
    },
  ],
});

/** Newest additions go first in liked songs and last in playlists, as in Spotify. */
export function addToDemoPlaylist(library: DemoLibrary, playlistId: string, track: Track): DemoLibrary {
  const next = structuredClone(library);
  if (!next.catalog.some((t) => t.id === track.id)) next.catalog.push(track);
  const playlist = next.playlists.find((p) => p.id === playlistId);
  if (playlist && !playlist.trackIds.includes(track.id)) {
    if (playlistId === LIKED_ID) playlist.trackIds.unshift(track.id);
    else playlist.trackIds.push(track.id);
    playlist.added = { ...playlist.added, [track.id]: new Date().toISOString() };
  }
  return next;
}

export function previewDemoTrack(library: DemoLibrary, sourceId: string, track: Track, smart: SmartPlaylist[]): SmartPlaylist[] {
  const next = addToDemoPlaylist(library, sourceId, track);
  if (!next.playlists.some((p) => p.id === sourceId)) return [];
  const tracks = demoTracks(next, sourceId);
  return smart.filter((list) => list.sourceId === sourceId && evaluate(tracks, list).some((t) => t.id === track.id));
}

export function createDemoProvider(
  read: () => DemoLibrary,
  write: (library: DemoLibrary) => void,
): MusicProvider & { removeTrackFromSource(sourceId: string, trackId: string): void } {
  const find = (library: DemoLibrary, id: string) => {
    const playlist = library.playlists.find((p) => p.id === id);
    if (!playlist) throw new Error('No se encontró la playlist.');
    return playlist;
  };
  const update = (id: string, change: (playlist: DemoLibrary['playlists'][number]) => void) => {
    const library = read();
    change(find(library, id));
    write(library);
  };

  return {
    async listPlaylists() {
      return read().playlists.map((p) => ({ id: p.id, name: p.name, total: p.trackIds.length }));
    },
    async getTracks(id) {
      return demoTracks(read(), id);
    },
    removeTrackFromSource(sourceId, trackId) {
      update(sourceId, (source) => {
        if (source.managed) throw new Error('No se pueden quitar temas de una playlist inteligente.');
        source.trackIds = source.trackIds.filter((id) => id !== trackId);
      });
    },
    async createPlaylist(name) {
      const library = read();
      const id = `demo-smart-${crypto.randomUUID()}`;
      library.playlists.push({ id, name, trackIds: [], managed: true });
      write(library);
      return { id, name, total: 0 };
    },
    async renamePlaylist(id, name) {
      update(id, (p) => (p.name = name));
    },
    async writePlaylist(id, _plan, desired) {
      update(id, (p) => (p.trackIds = desired.map((t) => t.id)));
    },
  };
}
