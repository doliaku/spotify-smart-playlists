import { describe, expect, it } from 'vitest';
import { describeCriteria } from './labels';
import { completeRules, evaluate, isRuleComplete, matchesRule, parseLimit, ruleNeeds } from './rules';
import type { Criteria, Rule, RuleNode, Track } from './types';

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

const NOW = new Date(2026, 2, 31, 12);
const added = (id: string, date: Date, patch: Partial<Track> = {}) => track(id, { addedAt: date.toISOString(), ...patch });
const run = (tracks: Track[], patch: Partial<Criteria> & { id?: string }) =>
  evaluate(tracks, { ...criteria(patch), id: patch.id }, NOW).map((t) => t.id);

describe('rule groups', () => {
  const tracks = [
    track('soda80', { artists: ['Soda Stereo'], year: 1986 }),
    track('soda90', { artists: ['Soda Stereo'], year: 1992 }),
    track('charly80', { year: 1983 }),
    track('charly90', { year: 1994 }),
    track('floyd80', { artists: ['Pink Floyd'], year: 1987 }),
  ];
  const bands = { id: 'g', match: 'any' as const, rules: [rule('artist', 'is', 'Soda Stereo'), rule('artist', 'is', 'Charly García')] };
  const eighties = rule('year', 'between', '1980', '1989');

  it('nests OR inside AND and AND inside OR', () => {
    expect(run(tracks, { rules: [bands, eighties] })).toEqual(['soda80', 'charly80']);
    const soda = { id: 's', match: 'all' as const, rules: [rule('artist', 'is', 'Soda Stereo'), eighties] };
    const charly = { id: 'c', match: 'all' as const, rules: [rule('artist', 'is', 'Charly García'), rule('year', 'after', '1990')] };
    expect(run(tracks, { match: 'any', rules: [soda, charly] })).toEqual(['soda80', 'charly90']);
  });

  it('is incomplete with an unfinished or missing rule, and previews without it', () => {
    const half = { ...bands, rules: [...bands.rules, rule('title', 'is', '')] };
    expect(isRuleComplete(half)).toBe(false);
    expect(isRuleComplete({ ...bands, rules: [] })).toBe(false);
    expect(completeRules([half, { ...bands, rules: [rule('title', 'is', '')] }])).toEqual([bands]);
  });

  it('describes groups with parentheses', () => {
    expect(describeCriteria(criteria({ rules: [bands, eighties], limit: 2, limitUnit: 'hours' }))).toBe(
      '(Artista es Soda Stereo o Artista es Charly García) y Año está entre 1980 y 1989 · máx. 2 horas',
    );
  });
});

describe('new conditions', () => {
  it('supports "ends with", "is not" and typographic apostrophes', () => {
    const t = track('a', { title: 'Don’t Stop' });
    expect(matchesRule(t, rule('title', 'endsWith', 'STOP'))).toBe(true);
    expect(matchesRule(t, rule('title', 'endsWith', "don't"))).toBe(false);
    expect(matchesRule(t, rule('title', 'is', "Don't stop"))).toBe(true);
    expect(matchesRule(t, rule('year', 'isNot', '1984'))).toBe(false);
    expect(matchesRule(t, rule('year', 'isNot', '1985'))).toBe(true);
    expect(matchesRule(track('b', { year: null }), rule('year', 'isNot', '1985'))).toBe(false);
  });

  it('rejects years that are not four digits', () => {
    for (const bad of ['80', '19844', '1984.5']) expect(isRuleComplete(rule('year', 'equals', bad))).toBe(false);
    expect(isRuleComplete(rule('year', 'between', '1980', '89'))).toBe(false);
  });

  it('keeps accepting whole years written with decimals', () => {
    for (const year of ['1984.0', '1984,00']) expect(matchesRule(track('a'), rule('year', 'equals', year))).toBe(true);
    expect(isRuleComplete(rule('year', 'between', '1980.0', '1989.0'))).toBe(true);
    expect(isRuleComplete(rule('year', 'equals', '80.0'))).toBe(false);
  });

  it('filters by date added, relative and absolute', () => {
    const tracks = [
      added('today', new Date(2026, 2, 31, 9)),
      added('lastMonth', new Date(2026, 1, 28, 13)),
      added('old', new Date(2025, 11, 1, 12)),
      track('unknown'),
    ];
    const by = (op: Rule['op'], value: string, value2?: string) => run(tracks, { rules: [rule('added', op, value, value2)] });
    expect(by('inLast', '7', 'days')).toEqual(['today']);
    expect(by('inLast', '5', 'weeks')).toEqual(['today', 'lastMonth']);
    // One month before March 31 is February 28, not March 3.
    expect(by('inLast', '1', 'months')).toEqual(['today', 'lastMonth']);
    expect(by('notInLast', '1', 'months')).toEqual(['old']);
    expect(by('equals', '2026-02-28')).toEqual(['lastMonth']);
    expect(by('isNot', '2026-02-28')).toEqual(['today', 'old']);
    expect(by('before', '2026-02-28')).toEqual(['old']);
    expect(by('after', '2026-02-28')).toEqual(['today']);
    expect(by('between', '2026-02-28', '2025-12-01')).toEqual(['lastMonth', 'old']);
    for (const bad of ['0', '-1', '1.5', '']) expect(isRuleComplete(rule('added', 'inLast', bad))).toBe(false);
  });
});

describe('limits and sorting', () => {
  const tracks = [
    added('b', new Date(2026, 0, 2), { album: 'B', durationMs: 4 * 60_000 }),
    added('c', new Date(2026, 0, 3), { album: 'C', durationMs: 50 * 60_000 }),
    added('a', new Date(2026, 0, 1), { album: 'A', durationMs: 2 * 60_000 }),
  ];
  const rules = [rule('year', 'after', '1900')];

  it('sorts by date added, album and longest duration', () => {
    expect(run(tracks, { rules, sort: 'addedDesc' })).toEqual(['c', 'b', 'a']);
    expect(run(tracks, { rules, sort: 'addedAsc' })).toEqual(['a', 'b', 'c']);
    expect(run(tracks, { rules, sort: 'album' })).toEqual(['a', 'b', 'c']);
    expect(run(tracks, { rules, sort: 'durationDesc' })).toEqual(['c', 'b', 'a']);
  });

  it('dates a repeated track by its latest copy', () => {
    const repeated = [
      added('a', new Date(2025, 0, 1)),
      added('b', new Date(2026, 1, 1)),
      added('a', new Date(2026, 2, 30)),
      track('a'),
    ];
    expect(run(repeated, { rules: [rule('added', 'inLast', '7', 'days')] })).toEqual(['a']);
    expect(run(repeated, { rules, sort: 'addedDesc' })).toEqual(['a', 'b']);
    expect(run(repeated, { rules })).toEqual(['a', 'b']);
  });

  it('limits by total time without going over', () => {
    const by = (limit: number, limitUnit: Criteria['limitUnit']) => run(tracks, { rules, limit, limitUnit });
    expect(by(54, 'minutes')).toEqual(['b', 'c']);
    expect(by(53, 'minutes')).toEqual(['b']);
    expect(by(3, 'minutes')).toEqual([]);
    expect(by(1, 'hours')).toEqual(['b', 'c', 'a']);
    expect(by(1, 'tracks')).toEqual(['b']);
  });

  it('takes fractions of time but only whole tracks', () => {
    expect(parseLimit('1.5', 'hours')).toBe(1.5);
    expect(parseLimit('0.5', 'minutes')).toBe(0.5);
    expect(parseLimit('1.5')).toBe(1);
    for (const none of ['', '0', '-1', 'x']) expect(parseLimit(none, 'hours')).toBeNull();
    expect(parseLimit('0.5')).toBeNull();
    expect(run(tracks, { rules, limit: 0.1, limitUnit: 'hours' })).toEqual(['b']);
  });

  it('shuffles the same way on every evaluation, per playlist', () => {
    const many = Array.from({ length: 20 }, (_, i) => track(String(i)));
    const first = run(many, { id: 'x', rules, sort: 'random' });
    expect(run([...many].reverse(), { id: 'x', rules, sort: 'random' })).toEqual(first);
    expect(first).not.toEqual(many.map((t) => t.id));
    expect(run(many, { id: 'y', rules, sort: 'random' })).not.toEqual(first);
  });
});

describe('genre and top tracks', () => {
  const base: Track = { id: 't', uri: 't', title: 'T', artists: ['A'], album: 'X', year: 1990, durationMs: 1000, popularity: null };
  const track: Track = { ...base, genres: ['Rock en Español', 'alternative rock'], topRanges: ['short_term'] };
  const rule = (field: Rule['field'], op: Rule['op'], value: string): Rule => ({ id: 'r', field, op, value });

  it('matches any genre of the track, ignoring case and accents', () => {
    expect(matchesRule(track, rule('genre', 'contains', 'ROCK'))).toBe(true);
    expect(matchesRule(track, rule('genre', 'is', 'rock en espanol'))).toBe(true);
    expect(matchesRule(track, rule('genre', 'is', 'rock'))).toBe(false);
    expect(matchesRule(track, rule('genre', 'notContains', 'alternative'))).toBe(false);
    expect(matchesRule(track, rule('genre', 'notContains', 'metal'))).toBe(true);
    expect(matchesRule(base, rule('genre', 'contains', 'rock'))).toBe(false);
  });

  it('matches membership of a top tracks period', () => {
    expect(matchesRule(track, rule('topTracks', 'is', 'short_term'))).toBe(true);
    expect(matchesRule(track, rule('topTracks', 'isNot', 'short_term'))).toBe(false);
    expect(matchesRule(track, rule('topTracks', 'is', 'long_term'))).toBe(false);
    expect(matchesRule(base, rule('topTracks', 'isNot', 'long_term'))).toBe(true);
    expect(isRuleComplete(rule('topTracks', 'is', 'forever'))).toBe(false);
  });

  it('reports the data needed, including from groups, and describes the rules', () => {
    const rules: RuleNode[] = [
      { id: 'g', match: 'any', rules: [rule('topTracks', 'is', 'long_term'), rule('genre', 'contains', 'rock')] },
      rule('topTracks', 'isNot', 'long_term'),
    ];
    expect(ruleNeeds(rules)).toEqual({ genre: true, ranges: ['long_term'], playCount: false });
    expect(ruleNeeds([rule('artist', 'is', 'A')])).toEqual({ genre: false, ranges: [], playCount: false });
    expect(describeCriteria({ match: 'all', rules, sort: 'source', limit: null }))
      .toBe('(Tus más escuchados está en De siempre o Género contiene rock) y Tus más escuchados no está en De siempre');
  });
});

describe('play counts', () => {
  it('matches counts within numeric bounds, defaults to zero and rejects invalid inputs', () => {
    expect(matchesRule(track('unplayed'), rule('playCount', 'equals', '0'))).toBe(true);
    expect(matchesRule(track('played', { playCount: 4 }), rule('playCount', 'between', '4', '6'))).toBe(true);
    expect(matchesRule(track('played', { playCount: 4 }), rule('playCount', 'after', '4'))).toBe(false);
    for (const value of ['', '-1', '0.5', 'abc']) expect(isRuleComplete(rule('playCount', 'equals', value))).toBe(false);
  });

  it('enriches for nested rules or sorting and sorts before applying the limit', () => {
    const tracks = [track('never'), track('three', { playCount: 3 }), track('one', { playCount: 1 })];
    const rules: RuleNode[] = [{ id: 'group', match: 'all', rules: [rule('playCount', 'after', '0')] }];
    expect(ruleNeeds(rules).playCount).toBe(true);
    expect(ruleNeeds([], 'playCountAsc').playCount).toBe(true);
    expect(evaluate(tracks, criteria({ rules, sort: 'playCountDesc', limit: 1 })).map((t) => t.id)).toEqual(['three']);
    expect(evaluate(tracks, criteria({ rules: [rule('title', 'isNot', 'none')], sort: 'playCountAsc' })).map((t) => t.id))
      .toEqual(['never', 'one', 'three']);
  });
});
