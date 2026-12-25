import { describe, expect, it } from 'vitest';
import { emptyPlayHistory, normalizePlayHistory, recordPlays } from './plays';

const at = (offset: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, offset)).toISOString();
const uri = (id: string) => `spotify:track:${id}`;
const event = (id: string, offset: number) => ({ played_at: at(offset), track: { type: 'track', id, uri: uri(id) } });

describe('play history', () => {
  it('counts the same track again only when played at a new time and uses the original URI of relinked tracks', () => {
    const relinked = { ...event('replacement', 2), track: { ...event('replacement', 2).track, linked_from: { uri: uri('a') } } };
    const first = recordPlays(emptyPlayHistory(), [event('a', 1), event('a', 1), event('b', 1), relinked]);
    expect(first).toEqual({
      added: 3,
      history: { counts: { [uri('a')]: 2, [uri('b')]: 1 }, seen: [`${at(2)}|${uri('a')}`, `${at(1)}|${uri('a')}`, `${at(1)}|${uri('b')}`] },
    });
    expect(recordPlays(first.history, [relinked, event('a', 1)]).history).toBe(first.history);
  });

  it('skips unavailable, non-track and undated entries and leaves an empty history unchanged', () => {
    const history = emptyPlayHistory();
    const items = [null, { played_at: at(1), track: null }, { played_at: '', track: event('a', 1).track },
      { ...event('a', 1), track: { type: 'episode' } }, { track: event('a', 1).track }];
    expect(recordPlays(history, items)).toEqual({ history, added: 0 });
    expect(recordPlays(history, []).history).toBe(history);
  });

  it('caps timestamp keys newest first without dropping cumulative counts', () => {
    const { history } = recordPlays(emptyPlayHistory(), Array.from({ length: 205 }, (_, i) => event('a', i)));
    expect(history.counts).toEqual({ [uri('a')]: 205 });
    expect(history.seen).toHaveLength(200);
    expect(history.seen[0]).toBe(`${at(204)}|${uri('a')}`);
    expect(history.seen.at(-1)).toBe(`${at(5)}|${uri('a')}`);
  });

  it('normalizes stored JSON and ignores bad keys and values', () => {
    const key = `${at(1)}|${uri('a')}`;
    expect(normalizePlayHistory(null)).toEqual(emptyPlayHistory());
    expect(normalizePlayHistory({
      counts: { [uri('a')]: 1, [uri('b')]: -1, [uri('c')]: 0.5, [uri('d')]: '2', invalid: 5 },
      seen: [false, 'not a key', key, key],
    })).toEqual({ counts: { [uri('a')]: 1 }, seen: [key] });
  });

  it('preserves a valid owner when reading and adding plays', () => {
    const history = normalizePlayHistory({ ...emptyPlayHistory(), userId: 'owner' });
    expect(history.userId).toBe('owner');
    expect(recordPlays(history, [event('a', 1)]).history.userId).toBe('owner');
    expect(normalizePlayHistory({ ...history, userId: 1 })).not.toHaveProperty('userId');
  });
});
