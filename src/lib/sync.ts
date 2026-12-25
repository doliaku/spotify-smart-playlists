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

export type SyncPatch = Partial<Pick<SmartPlaylist, 'targetId' | 'lastSync' | 'trackCount' | 'error'>>;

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
  playlists: Map<string, PlaylistInfo>,
  hooks: SyncHooks,
  force: boolean,
) {
  // A limited playlist list is incomplete: not being in it doesn't mean a playlist is gone.
  const partial = Boolean(provider.playlistLimit?.());
  const fresh = force || partial;
  if (!partial && !playlists.has(list.sourceId)) {
    throw new Error('La lista origen ya no está disponible. Edita la regla y elige otra.');
  }
  if (list.rules.length === 0 || !list.rules.every(isRuleComplete)) {
    throw new Error('Hay reglas incompletas.');
  }
  const target = list.targetId ? playlists.get(list.targetId) : undefined;
  if (!partial && list.targetId && !target) {
    throw new Error('La playlist destino no está en tu biblioteca. Si la borraste, usa “Volver a crear”.');
  }

  const source = await provider.getTracks(list.sourceId, fresh);
  // A failed lookup must stop here: matching without the data would empty the playlist.
  const desired = evaluate(provider.enrich ? await provider.enrich(source, list.rules, list.sort) : source, list);
  let { targetId } = list;
  let current: string[] = [];
  let others = 0;
  const created = !targetId;

  if (!targetId) {
    const target = await provider.createPlaylist(list.name);
    targetId = target.id;
    playlists.set(target.id, target);
    hooks.patch(list.id, { targetId });
  } else {
    if (target && target.name !== list.name) {
      await provider.renamePlaylist(targetId, list.name);
      playlists.set(targetId, { ...target, name: list.name });
    }
    current = (await provider.getTracks(targetId, fresh)).map((t) => t.uri);
    others = provider.otherItems?.(targetId) ?? 0;
  }

  const plan = planSync(current, desired.map((t) => t.uri));
  // Items that aren't tracks can only be removed by replacing the whole playlist.
  if (others) plan.strategy = 'replace';
  if (plan.strategy !== 'none') await provider.writePlaylist(targetId, plan, desired);

  const written = playlists.get(targetId);
  if (written) playlists.set(targetId, { ...written, total: desired.length });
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
  const playlists = new Map((await provider.listPlaylists()).map((playlist) => [playlist.id, playlist]));
  for (const list of lists) {
    try {
      await syncOne(provider, list, playlists, hooks, force);
    } catch (error) {
      if (error instanceof SpotifyError && (error.code === 'rate_limited' || error.code === 'auth_expired' || error.code === 'invalid_client')) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (message !== list.error) hooks.log({ playlistName: list.name, kind: 'error', message });
      hooks.patch(list.id, { error: message });
    }
  }
  return [...playlists.values()];
}
