import { SpotifyError } from './errors';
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

const describe = (plan: WritePlan) => {
  const parts = [];
  if (plan.added.length) parts.push(`+${plan.added.length} agregados`);
  if (plan.removed.length) parts.push(`−${plan.removed.length} quitados`);
  return parts.join(', ') || 'orden actualizado';
};

async function syncOne(
  provider: MusicProvider,
  list: SmartPlaylist,
  playlists: Map<string, PlaylistInfo>,
  hooks: SyncHooks,
  force: boolean,
) {
  if (!playlists.has(list.sourceId)) {
    throw new Error('La lista origen ya no está disponible. Edita la regla y elige otra.');
  }
  if (list.rules.length === 0 || !list.rules.every(isRuleComplete)) {
    throw new Error('Hay reglas incompletas.');
  }
  if (list.targetId && !playlists.has(list.targetId)) {
    throw new Error('La playlist destino no está en tu biblioteca. Si la borraste, usa “Volver a crear”.');
  }

  const desired = evaluate(await provider.getTracks(list.sourceId, force), list);
  let { targetId } = list;
  let current: string[] = [];
  const created = !targetId;

  if (!targetId) {
    const target = await provider.createPlaylist(list.name);
    targetId = target.id;
    playlists.set(target.id, target);
    hooks.patch(list.id, { targetId, syncedName: list.name });
  } else {
    if (list.syncedName !== list.name) {
      await provider.renamePlaylist(targetId, list.name);
      const target = playlists.get(targetId)!;
      playlists.set(targetId, { ...target, name: list.name });
      hooks.patch(list.id, { syncedName: list.name });
    }
    current = (await provider.getTracks(targetId, force)).map((t) => t.uri);
  }

  const plan = planSync(current, desired.map((t) => t.uri));
  if (plan.strategy !== 'none') await provider.writePlaylist(targetId, plan, desired);

  const target = playlists.get(targetId)!;
  playlists.set(targetId, { ...target, total: desired.length });
  hooks.patch(list.id, { lastSync: new Date().toISOString(), trackCount: desired.length, error: undefined });
  if (created) {
    hooks.log({ playlistName: list.name, kind: 'created', message: `Playlist creada con ${desired.length} temas` });
  } else if (plan.strategy !== 'none') {
    hooks.log({ playlistName: list.name, kind: 'updated', message: describe(plan) });
  }
}

export async function syncAll(
  provider: MusicProvider,
  lists: SmartPlaylist[],
  hooks: SyncHooks,
  force = false,
): Promise<PlaylistInfo[]> {
  const playlists = new Map((await provider.listPlaylists()).map((playlist) => [playlist.id, playlist]));
  for (const list of lists) {
    try {
      await syncOne(provider, list, playlists, hooks, force);
    } catch (error) {
      if (error instanceof SpotifyError && (error.code === 'rate_limited' || error.code === 'auth_expired')) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (message !== list.error) hooks.log({ playlistName: list.name, kind: 'error', message });
      hooks.patch(list.id, { error: message });
    }
  }
  return [...playlists.values()];
}
