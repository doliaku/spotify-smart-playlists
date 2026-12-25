import type { Criteria, NumberField, Rule, SortKey, TextField, Track } from './types';

export const isTextField = (field: Rule['field']): field is TextField =>
  field === 'artist' || field === 'title' || field === 'album';

export const normalize = (text: string) =>
  text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

/** Years and popularity are plain numbers; durations are "m:ss" or minutes, returned in seconds. */
export function parseNumber(field: NumberField, raw: string | undefined): number | null {
  const text = (raw ?? '').trim().replace(',', '.');
  if (field === 'duration') {
    const clock = /^(\d+):([0-5]\d)$/.exec(text);
    if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  }
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  return field === 'duration' ? Math.round(Number(text) * 60) : Number(text);
}

export function isRuleComplete(rule: Rule): boolean {
  if (isTextField(rule.field)) return normalize(rule.value) !== '';
  if (parseNumber(rule.field, rule.value) === null) return false;
  return rule.op !== 'between' || parseNumber(rule.field, rule.value2) !== null;
}

export function matchesRule(track: Track, rule: Rule): boolean {
  if (!isRuleComplete(rule)) return false;
  if (isTextField(rule.field)) {
    const needle = normalize(rule.value);
    const values = (
      rule.field === 'artist' ? track.artists : [rule.field === 'title' ? track.title : track.album]
    ).map(normalize);
    switch (rule.op) {
      case 'contains':
        return values.some((v) => v.includes(needle));
      case 'notContains':
        return !values.some((v) => v.includes(needle));
      case 'is':
        return values.includes(needle);
      case 'isNot':
        return !values.includes(needle);
      case 'startsWith':
        return values.some((v) => v.startsWith(needle));
      default:
        return false;
    }
  }

  const actual =
    rule.field === 'year'
      ? track.year
      : rule.field === 'popularity'
        ? track.popularity
        : Math.floor(track.durationMs / 1000);
  if (actual === null) return false;
  const value = parseNumber(rule.field, rule.value)!;
  switch (rule.op) {
    case 'equals':
      return actual === value;
    case 'before':
      return actual < value;
    case 'after':
      return actual > value;
    case 'between': {
      const other = parseNumber(rule.field, rule.value2)!;
      return actual >= Math.min(value, other) && actual <= Math.max(value, other);
    }
    default:
      return false;
  }
}

const comparators: Record<Exclude<SortKey, 'source'>, (a: Track, b: Track) => number> = {
  yearAsc: (a, b) => (a.year ?? Infinity) - (b.year ?? Infinity),
  yearDesc: (a, b) => (b.year ?? -Infinity) - (a.year ?? -Infinity),
  title: (a, b) => a.title.localeCompare(b.title, 'es'),
  artist: (a, b) => (a.artists[0] ?? '').localeCompare(b.artists[0] ?? '', 'es'),
  popularity: (a, b) => (b.popularity ?? -1) - (a.popularity ?? -1),
  duration: (a, b) => a.durationMs - b.durationMs,
};

export function evaluate(tracks: Track[], { match, rules, sort, limit }: Criteria): Track[] {
  if (rules.length === 0) return [];
  const seen = new Set<string>();
  const matched = tracks.filter((track) => {
    if (seen.has(track.uri)) return false;
    seen.add(track.uri);
    const test = (rule: Rule) => matchesRule(track, rule);
    return match === 'all' ? rules.every(test) : rules.some(test);
  });
  if (sort !== 'source') matched.sort(comparators[sort]);
  return limit && limit > 0 ? matched.slice(0, limit) : matched;
}
