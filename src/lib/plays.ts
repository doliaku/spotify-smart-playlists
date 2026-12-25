import { toTrack } from './spotify';
import type { Track } from './types';

const SEEN_LIMIT = 200;

export interface PlayHistory {
  counts: Record<string, number>;
  seen: string[];
  userId?: string;
}

export const emptyPlayHistory = (): PlayHistory => ({ counts: {}, seen: [] });

export function normalizePlayHistory(raw: unknown): PlayHistory {
  if (!raw || typeof raw !== 'object') return emptyPlayHistory();
  const { counts, seen, userId } = raw as Partial<PlayHistory>;
  return {
    counts: Object.fromEntries(Object.entries(counts && typeof counts === 'object' && !Array.isArray(counts) ? counts : {})
      .filter(([uri, count]) => uri.startsWith('spotify:track:') && Number.isSafeInteger(count) && count >= 0)),
    seen: Array.isArray(seen) ? newest(new Set(seen.filter((key) =>
      typeof key === 'string' && key.includes('|spotify:track:') && Number.isFinite(playedTime(key)),
    ))) : [],
    ...(typeof userId === 'string' && userId ? { userId } : {}),
  };
}

const playedTime = (key: string) => Date.parse(key.split('|', 1)[0]);
const newest = (keys: Set<string>) => [...keys].sort((a, b) => playedTime(b) - playedTime(a)).slice(0, SEEN_LIMIT);

export function recordPlays(history: PlayHistory, items: any[]): { history: PlayHistory; added: number } {
  const counts = { ...history.counts };
  const seen = new Set(history.seen);
  let added = 0;
  for (const item of items) {
    const at = typeof item?.played_at === 'string' ? Date.parse(item.played_at) : NaN;
    if (!Number.isFinite(at)) continue;
    const uri = toTrack(item.track)?.uri;
    if (typeof uri !== 'string' || !uri.startsWith('spotify:track:')) continue;
    const key = `${new Date(at).toISOString()}|${uri}`;
    if (seen.has(key)) continue;
    seen.add(key);
    counts[uri] = (counts[uri] ?? 0) + 1;
    added++;
  }
  return { history: added ? { ...history, counts, seen: newest(seen) } : history, added };
}

export const attachPlayCounts = (tracks: Track[], counts: PlayHistory['counts']) =>
  tracks.map((track) => ({ ...track, playCount: counts[track.uri] ?? 0 }));
