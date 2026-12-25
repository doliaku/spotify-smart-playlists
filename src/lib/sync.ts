import { evaluate, isRuleComplete } from './rules';
import type { LogEntry, MusicProvider, PlaylistInfo, SmartPlaylist, WritePlan } from './types';

/** Decides the cheapest write that turns `current` into `desired` (both lists of track URIs). */
export function planSync(current: string[], desired: string[]): WritePlan {
  const wanted = new Set(desired);
  const present = new Set(current);
  const added = desired.filter((uri) => !present.has(uri));
  const removed = [...present].filter((uri) => !wanted.has(uri));
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((uri, i) => uri === b[i]);

  if (same(current, desired)) return { strategy: 'none', added, removed };
  const afterIncremental = [...current.filter((uri) => wanted.has(uri)), ...added];
  const incremental = present.size === current.length && same(afterIncremental, desired);
  return { strategy: incremental ? 'incremental' : 'replace', added, removed };
}

export type SyncPatch = Partial<Pick<SmartPlaylist, 'targetId' | 'syncedName' | 'lastSync' | 'trackCount' | 'error'>>;

export interface SyncHooks {
  /** Called as soon as there is something to persist, so a later failure can't lose a new targetId. */
  patch(id: string, patch: SyncPatch): void;
  log(entry: Omit<LogEntry, 'id' | 'at'>): void;
}

const describe = (plan: WritePlan, others: number) => {
  const parts = [];
  if (plan.added.length) parts.push(`+${plan.added.length} agregados`);
  const removed = plan.removed.length + others;
  if (removed) parts.push(`−${removed} quitados`);
  return parts.join(', ') || 'orden actualizado';
};

async function syncOne(
  provider: MusicProvider,
  list: SmartPlaylist,
  playlists: PlaylistInfo[],
  hooks: SyncHooks,
  force: boolean,
) {
  if (!playlists.some((p) => p.id === list.sourceId)) {
    throw new Error('La lista origen ya no está disponible. Edita la regla y elige otra.');
  }
  if (list.rules.length === 0 || !list.rules.every(isRuleComplete)) {
    throw new Error('Hay reglas incompletas.');
  }
  if (list.targetId && !playlists.some((p) => p.id === list.targetId)) {
    throw new Error('La playlist destino no está en tu biblioteca. Si la borraste, usa “Volver a crear”.');
  }

  const desired = evaluate(await provider.getTracks(list.sourceId, force), list);
  let { targetId } = list;
  let current: string[] = [];
  let others = 0;
  const created = !targetId;

  if (!targetId) {
    targetId = (await provider.createPlaylist(list.name)).id;
    hooks.patch(list.id, { targetId, syncedName: list.name });
  } else {
    if (list.syncedName !== list.name) {
      await provider.renamePlaylist(targetId, list.name);
      hooks.patch(list.id, { syncedName: list.name });
    }
    current = (await provider.getTracks(targetId, force)).map((t) => t.uri);
    others = provider.otherItems?.(targetId) ?? 0;
  }

  const plan = planSync(current, desired.map((t) => t.uri));
  // Items that aren't tracks can only be removed by replacing the whole playlist.
  if (others) plan.strategy = 'replace';
  if (plan.strategy !== 'none') await provider.writePlaylist(targetId, plan, desired);

  hooks.patch(list.id, { lastSync: new Date().toISOString(), trackCount: desired.length, error: undefined });
  if (created) {
    hooks.log({ playlistName: list.name, kind: 'created', message: `Playlist creada con ${desired.length} temas` });
  } else if (plan.strategy !== 'none') {
    hooks.log({ playlistName: list.name, kind: 'updated', message: describe(plan, others) });
  }
}

export async function syncAll(
  provider: MusicProvider,
  lists: SmartPlaylist[],
  hooks: SyncHooks,
  force = false,
): Promise<PlaylistInfo[]> {
  const playlists = await provider.listPlaylists();
  for (const list of lists) {
    try {
      await syncOne(provider, list, playlists, hooks, force);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== list.error) hooks.log({ playlistName: list.name, kind: 'error', message });
      hooks.patch(list.id, { error: message });
    }
  }
  return playlists;
}
