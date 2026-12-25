import { DATE_UNITS, FIELD_LABELS, LIMIT_UNITS, SORT_LABELS, opsFor } from '../src/lib/labels';
import { isRelativeDateOp, TOP_RANGES } from '../src/lib/rules';

export const text = (value) => typeof value === 'string' && value.trim().length > 0;
const spotifyId = (value) => typeof value === 'string' && /^[\w-]+$/.test(value);
const isMatch = (match) => match === 'all' || match === 'any';
const hasKey = (options, key) => typeof key === 'string' && Object.hasOwn(options, key);
const isRule = (rule) => {
  if (!rule || !text(rule.id)) return false;
  if ('rules' in rule) {
    return isMatch(rule.match) && Array.isArray(rule.rules) && rule.rules.length > 0 && rule.rules.every(isRule);
  }
  return hasKey(FIELD_LABELS, rule.field) && hasKey(opsFor(rule.field), rule.op) &&
    typeof rule.value === 'string' && (rule.value2 === undefined || typeof rule.value2 === 'string') &&
    (rule.field !== 'topTracks' || hasKey(TOP_RANGES, rule.value)) &&
    (!isRelativeDateOp(rule.op) || !rule.value2 || hasKey(DATE_UNITS, rule.value2));
};
const isLimit = (limit, unit = 'tracks') =>
  hasKey(LIMIT_UNITS, unit) && (limit === null ||
    (Number.isFinite(limit) && limit > 0 && (unit !== 'tracks' || Number.isInteger(limit))));
export const isList = (list) => list && text(list.id) && text(list.name) && spotifyId(list.sourceId) &&
  isMatch(list.match) && hasKey(SORT_LABELS, list.sort) && isLimit(list.limit, list.limitUnit) &&
  (list.targetId == null || spotifyId(list.targetId)) &&
  Array.isArray(list.rules) && list.rules.every(isRule);
