import { describe, expect, it, vi } from 'vitest';
import { addToDemoPlaylist, createDemoData, createDemoLibrary, createDemoProvider } from './demo';
import { SpotifyError } from './errors';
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
});
