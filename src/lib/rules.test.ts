import { describe, expect, it } from 'vitest';
import { evaluate, isRuleComplete, matchesRule } from './rules';
import type { Criteria, Rule, Track } from './types';

const track = (id: string, patch: Partial<Track> = {}): Track => ({
  id,
  uri: `spotify:track:${id}`,
  title: id,
  artists: ['Charly García'],
  album: 'Piano bar',
  year: 1984,
  durationMs: 210_500,
  popularity: 50,
  ...patch,
});

const rule = (field: Rule['field'], op: Rule['op'], value: string, value2?: string): Rule => ({ id: value, field, op, value, value2 });
const criteria = (patch: Partial<Criteria>): Criteria => ({ match: 'all', rules: [], sort: 'source', limit: null, ...patch });

describe('matchesRule', () => {
  it('ignores case and accents and looks at every artist', () => {
    const t = track('a', { artists: ['Pedro Aznar', 'Charly García'] });
    expect(matchesRule(t, rule('artist', 'is', 'CHARLY GARCIA'))).toBe(true);
    expect(matchesRule(t, rule('artist', 'isNot', 'charly garcia'))).toBe(false);
    expect(matchesRule(t, rule('artist', 'notContains', 'aznar'))).toBe(false);
    expect(matchesRule(t, rule('album', 'startsWith', 'piano'))).toBe(true);
    expect(matchesRule(t, rule('title', 'contains', 'z'))).toBe(false);
  });

  it('compares years with strict before/after and inclusive between in any order', () => {
    const t = track('a');
    expect(matchesRule(t, rule('year', 'equals', '1984'))).toBe(true);
    expect(matchesRule(t, rule('year', 'before', '1984'))).toBe(false);
    expect(matchesRule(t, rule('year', 'after', '1983'))).toBe(true);
    expect(matchesRule(t, rule('year', 'between', '1989', '1984'))).toBe(true);
    expect(matchesRule(track('b', { year: null }), rule('year', 'before', '2000'))).toBe(false);
  });

  it('reads durations as m:ss or minutes', () => {
    const t = track('a');
    expect(matchesRule(t, rule('duration', 'equals', '3:30'))).toBe(true);
    expect(matchesRule(t, rule('duration', 'between', '3', '4'))).toBe(true);
    expect(matchesRule(t, rule('duration', 'after', '3,5'))).toBe(false);
  });

  it('treats unfinished rules as incomplete and never matching', () => {
    for (const unfinished of [rule('artist', 'contains', ' '), rule('year', 'equals', 'ochenta'), rule('year', 'between', '1980')]) {
      expect(isRuleComplete(unfinished)).toBe(false);
      expect(matchesRule(track('a'), unfinished)).toBe(false);
    }
    expect(matchesRule(track('a', { popularity: null }), rule('popularity', 'before', '90'))).toBe(false);
  });
});

describe('evaluate', () => {
  const tracks = [track('new', { year: 1994 }), track('old', { year: 1982 }), track('other', { artists: ['Radiohead'], year: 1997 })];

  it('combines rules with AND or OR', () => {
    const rules = [rule('artist', 'contains', 'charly'), rule('year', 'after', '1990')];
    expect(evaluate(tracks, criteria({ rules })).map((t) => t.id)).toEqual(['new']);
    expect(evaluate(tracks, criteria({ rules, match: 'any' })).map((t) => t.id)).toEqual(['new', 'old', 'other']);
  });

  it('sorts before limiting and drops duplicates', () => {
    const rules = [rule('year', 'after', '1900')];
    const result = evaluate([...tracks, tracks[0]], criteria({ rules, sort: 'yearAsc', limit: 2 }));
    expect(result.map((t) => t.id)).toEqual(['old', 'new']);
    expect(evaluate([tracks[0], tracks[0]], criteria({ rules }))).toHaveLength(1);
  });

  it('matches nothing without rules', () => {
    expect(evaluate(tracks, criteria({ match: 'all' }))).toEqual([]);
  });
});
