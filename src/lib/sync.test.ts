import { describe, expect, it, vi } from 'vitest';
import { addToDemoPlaylist, createDemoData, createDemoLibrary, createDemoProvider, previewDemoTrack } from './demo';
import { SpotifyError } from './errors';
import { load, save } from './storage';
import { planSync, syncAll } from './sync';
import { LIKED_ID, type LogEntry, type SmartPlaylist } from './types';

describe('planSync', () => {
  it('does nothing when already equal', () => {
    expect(planSync(['a', 'b'], ['a', 'b'])).toEqual({ strategy: 'none', added: [], removed: [] });
  });
  it('appends and removes incrementally', () => {
    expect(planSync(['a', 'b'], ['b', 'c'])).toEqual({ strategy: 'incremental', added: ['c'], removed: ['a'] });
  });
  it('replaces when order or duplicates differ', () => {
    expect(planSync(['a', 'b'], ['c', 'a', 'b']).strategy).toBe('replace');
    expect(planSync(['b', 'a'], ['a', 'b']).strategy).toBe('replace');
    expect(planSync(['a', 'a'], ['a']).strategy).toBe('replace');
  });
  it('can empty a playlist', () => {
    expect(planSync(['a'], [])).toEqual({ strategy: 'incremental', added: [], removed: ['a'] });
  });
});

function setup() {
  let library = createDemoLibrary();
  const provider = createDemoProvider(() => structuredClone(library), (next) => (library = next));
  const lists: SmartPlaylist[] = createDemoData().smartPlaylists;
  const log: Omit<LogEntry, 'id' | 'at'>[] = [];
  const run = () =>
    syncAll(provider, lists, {
      patch: (id, patch) => Object.assign(lists.find((l) => l.id === id)!, patch),
      log: (entry) => log.push(entry),
    });
  const titles = async (list: SmartPlaylist) => (await provider.getTracks(list.targetId!)).map((t) => t.title);
  const add = (playlistId: string, title: string) =>
    (library = addToDemoPlaylist(library, playlistId, library.catalog.find((t) => t.title === title)!));
  return { provider, lists, log, run, titles, add, library: () => library };
}

describe('syncAll', () => {
  it('creates the target once and picks up matching additions only', async () => {
    const { lists, log, run, titles, add, library } = setup();
    await run();
    expect(await titles(lists[0])).toEqual(['Persiana americana', 'En la ciudad de la furia']);
    const playlistCount = library().playlists.length;

    await run();
    expect(library().playlists).toHaveLength(playlistCount);
    expect(log.map((e) => e.kind)).toEqual(['created', 'created']);

    add(LIKED_ID, 'Cuando pase el temblor');
    add(LIKED_ID, 'Money');
    await run();
    expect(await titles(lists[0])).toEqual(['Cuando pase el temblor', 'Persiana americana', 'En la ciudad de la furia']);
    expect(log.at(-1)).toMatchObject({ kind: 'updated', message: '+1 agregados' });
  });

  it('leaves the target untouched when the source disappears, logging the error once', async () => {
    const { lists, log, run, titles } = setup();
    await run();
    lists[1].sourceId = 'gone';
    await run();
    await run();
    expect(lists[1].error).toMatch('origen');
    expect(await titles(lists[1])).not.toHaveLength(0);
    expect(log.filter((e) => e.kind === 'error')).toHaveLength(1);
  });

  it('restores the name after a rename made outside the app', async () => {
    const { provider, lists, run } = setup();
    await run();
    await provider.renamePlaylist(lists[0].targetId!, 'Otro nombre');
    await run();
    expect((await provider.listPlaylists()).find((p) => p.id === lists[0].targetId)?.name).toBe(lists[0].name);
  });

  it('renames the target and does not recreate a missing one on its own', async () => {
    const { provider, lists, run, library } = setup();
    await run();
    lists[0].name = 'Soda 80';
    await run();
    expect((await provider.listPlaylists()).find((p) => p.id === lists[0].targetId)?.name).toBe('Soda 80');

    lists[0].targetId = 'deleted';
    const count = library().playlists.length;
    await run();
    expect(lists[0].error).toMatch('destino');
    expect(library().playlists).toHaveLength(count);
  });

  it.each(['rate_limited', 'auth_expired', 'invalid_client'] as const)('aborts the remaining playlists on %s', async (code) => {
    const { provider, lists, run, log } = setup();
    const error = new SpotifyError(code, 'Spotify no está disponible.');
    const getTracks = vi.spyOn(provider, 'getTracks').mockRejectedValueOnce(error);
    await expect(run()).rejects.toBe(error);
    expect(getTracks).toHaveBeenCalledExactlyOnceWith(lists[0].sourceId, false);
    expect(lists.every((list) => !list.targetId && !list.error)).toBe(true);
    expect(log).toEqual([]);
  });

  it('returns the updated catalog immediately after creating targets', async () => {
    const { lists, run } = setup();
    const catalog = await run();
    for (const list of lists) {
      expect(catalog.find((playlist) => playlist.id === list.targetId)).toMatchObject({
        name: list.name, total: list.trackCount,
      });
    }
  });

  it('persists a source removal and updates all targets sharing the source', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    try {
      const readLibrary = () => load('demo.library', createDemoLibrary);
      const readData = () => load('data.demo', createDemoData);
      const newProvider = () => createDemoProvider(readLibrary, (library) => save('demo.library', library));
      const provider = newProvider();
      const data = readData();
      data.smartPlaylists.push({
        ...data.smartPlaylists[0],
        id: 'persiana-only',
        name: 'Solo Persiana americana',
        rules: [{ id: 'title', field: 'title', op: 'is', value: 'Persiana americana' }],
      });
      const run = async (demo: ReturnType<typeof newProvider>, current: typeof data) => {
        await syncAll(demo, current.smartPlaylists, {
          patch: (id, patch) => Object.assign(current.smartPlaylists.find((list) => list.id === id)!, patch),
          log: (entry) => current.log.push({ ...entry, at: new Date().toISOString(), id: crypto.randomUUID() }),
        });
        save('data.demo', current);
      };
      await run(provider, data);
      const track = (await provider.getTracks(LIKED_ID)).find((t) => t.title === 'Persiana americana')!;
      provider.removeTrackFromSource(LIKED_ID, track.id);
      await run(provider, readData());

      const reloaded = newProvider();
      const saved = readData();
      const [soda, radiohead, persiana] = saved.smartPlaylists;
      expect((await reloaded.listPlaylists()).find((p) => p.id === LIKED_ID)?.total).toBe(17);
      expect((await reloaded.getTracks(LIKED_ID)).map((t) => t.id)).not.toContain(track.id);
      expect((await reloaded.getTracks('demo-ruta')).map((t) => t.id)).toContain(track.id);
      expect([soda.trackCount, radiohead.trackCount, persiana.trackCount]).toEqual([1, 4, 0]);
      expect((await reloaded.getTracks(soda.targetId!)).map((t) => t.title)).toEqual(['En la ciudad de la furia']);
      expect(await reloaded.getTracks(persiana.targetId!)).toEqual([]);
      expect(saved.log.filter((entry) => entry.kind === 'updated')).toMatchObject([
        { playlistName: soda.name, message: '−1 quitados' },
        { playlistName: persiana.name, message: '−1 quitados' },
      ]);
      const savedLog = [...saved.log];
      await run(reloaded, saved);
      expect(readData().log).toEqual(savedLog);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not remove tracks from missing or managed sources', async () => {
    const { provider, lists, run, titles } = setup();
    await run();
    const [list] = lists;
    const before = await titles(list);
    const [track] = await provider.getTracks(list.targetId!);
    expect(() => provider.removeTrackFromSource('missing', track.id)).toThrow('No se encontró la playlist.');
    expect(() => provider.removeTrackFromSource(list.targetId!, track.id)).toThrow('playlist inteligente');
    expect(await titles(list)).toEqual(before);
  });

  it('updates an existing target after a rule edit without changing another list on the source', async () => {
    const { lists, log, run, titles } = setup();
    const [edited] = lists;
    const unchanged = { ...edited, id: 'same-source', name: 'Otra lista de Soda' };
    lists.push(unchanged);
    await run();
    const target = edited.targetId;
    const original = await titles(unchanged);

    Object.assign(edited, {
      match: 'any',
      rules: [
        { id: 'zoom', field: 'title', op: 'is', value: 'Zoom' },
        { id: 'ligera', field: 'title', op: 'is', value: 'De música ligera' },
      ],
      sort: 'yearDesc',
      limit: 2,
    } satisfies Partial<SmartPlaylist>);
    await run();
    expect(edited.targetId).toBe(target);
    expect(await titles(edited)).toEqual(['Zoom', 'De música ligera']);
    expect(await titles(unchanged)).toEqual(original);
    expect(log.filter((entry) => entry.kind === 'updated')).toEqual([
      { playlistName: edited.name, kind: 'updated', message: '+2 agregados, −2 quitados' },
    ]);
  });
});

describe('previewDemoTrack', () => {
  it('reports only targets that will include a matching candidate after sorting and limiting', () => {
    const library = createDemoLibrary();
    const candidate = library.catalog.find((t) => t.title === 'Trátame suavemente')!;
    const [uncapped] = createDemoData().smartPlaylists;
    const capped = { ...uncapped, id: 'capped', sort: 'title', limit: 1 } satisfies SmartPlaylist;
    expect(previewDemoTrack(library, LIKED_ID, candidate, [uncapped, capped])).toEqual([uncapped]);
    expect(previewDemoTrack(library, LIKED_ID, candidate, [capped])).toEqual([]);
    expect(previewDemoTrack(library, 'missing', candidate, [capped])).toEqual([]);
  });

  it('uses the source’s actual insertion order for a capped playlist without duplicating existing tracks', () => {
    const library = createDemoLibrary();
    const candidate = library.catalog.find((t) => t.title === 'Trátame suavemente')!;
    const [list] = createDemoData().smartPlaylists;
    const capped = { ...list, sort: 'source', limit: 1 } satisfies SmartPlaylist;
    expect(previewDemoTrack(library, LIKED_ID, candidate, [capped])).toEqual([capped]);
    const alreadyLiked = library.catalog.find((t) => t.title === 'En la ciudad de la furia')!;
    expect(previewDemoTrack(library, LIKED_ID, alreadyLiked, [capped])).toEqual([]);
    const regular = { ...capped, sourceId: 'demo-ruta' };
    expect(previewDemoTrack(library, 'demo-ruta', candidate, [regular])).toEqual([]);
  });
});

describe('demo library', () => {
  it('gives a custom demo track zero plays instead of NaN', async () => {
    const id = 'demo-custom-9df08d16-ce1d-4e53-90a8-e63646c976b5';
    const library = createDemoLibrary();
    const updated = addToDemoPlaylist(library, LIKED_ID, { ...library.catalog[0], id, uri: `demo:track:${id}` });
    const tracks = await createDemoProvider(() => updated, () => {}).getTracks(LIKED_ID);
    expect(tracks.find((track) => track.id === id)?.playCount).toBe(0);
    expect(tracks.every((track) => Number.isInteger(track.playCount))).toBe(true);
  });

  it('dates additions so date rules pick up only what is new', async () => {
    const { lists, run, titles, add } = setup();
    lists[0].rules = [{ id: 'r', field: 'added', op: 'inLast', value: '1', value2: 'days' }];
    await run();
    expect(await titles(lists[0])).toEqual([]);
    add(LIKED_ID, 'Money');
    await run();
    expect(await titles(lists[0])).toEqual(['Money']);
  });
});

describe('demo genres and top tracks', () => {
  it('provides both, even for a library saved before they existed', async () => {
    const library = createDemoLibrary();
    const tracks = await createDemoProvider(() => library, () => {}).getTracks(LIKED_ID);
    expect(library.catalog.every((t) => t.genres === undefined)).toBe(true);
    expect(tracks.every((t) => t.genres!.length > 0)).toBe(true);
    for (const range of ['short_term', 'medium_term', 'long_term'] as const) {
      expect(tracks.some((t) => t.topRanges!.includes(range))).toBe(true);
    }
  });
});
