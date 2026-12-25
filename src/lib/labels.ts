import { isRelativeDateOp, isTextField, TOP_RANGES } from './rules';
import type { Criteria, LimitUnit, Rule, RuleNode, SortKey } from './types';

export const FIELD_LABELS: Record<Rule['field'], string> = {
  artist: 'Artista / Banda',
  genre: 'Género',
  year: 'Año / Época',
  title: 'Título',
  album: 'Álbum',
  popularity: 'Popularidad',
  playCount: 'Reproducciones',
  duration: 'Duración',
  added: 'Fecha agregado',
  topTracks: 'Tus más escuchados',
};

export const TEXT_OPS = {
  is: 'es',
  isNot: 'no es',
  contains: 'contiene',
  notContains: 'no contiene',
  startsWith: 'empieza con',
  endsWith: 'termina con',
} as const;

export const NUMBER_OPS = {
  equals: 'es igual a',
  isNot: 'no es igual a',
  before: 'es menor que',
  after: 'es mayor que',
  between: 'está entre',
} as const;

const YEAR_OPS = { ...NUMBER_OPS, equals: 'es', isNot: 'no es', before: 'es antes de', after: 'es después de' };

const DATE_OPS = { inLast: 'en los últimos', notInLast: 'no en los últimos', ...YEAR_OPS };

export const TOP_OPS = { is: 'está en', isNot: 'no está en' } as const;

export const DATE_UNITS = { days: 'días', weeks: 'semanas', months: 'meses' } as const;

export const LIMIT_UNITS: Record<LimitUnit, string> = { tracks: 'temas', minutes: 'minutos', hours: 'horas' };

export const opsFor = (field: Rule['field']): Record<string, string> =>
  isTextField(field) ? TEXT_OPS : field === 'topTracks' ? TOP_OPS : field === 'year' ? YEAR_OPS : field === 'added' ? DATE_OPS : NUMBER_OPS;

export const SORT_LABELS: Record<SortKey, string> = {
  source: 'Orden de la lista origen',
  yearAsc: 'Año (más antiguos primero)',
  yearDesc: 'Año (más nuevos primero)',
  addedDesc: 'Agregados más recientemente',
  addedAsc: 'Agregados hace más tiempo',
  title: 'Título',
  artist: 'Artista',
  album: 'Álbum',
  popularity: 'Popularidad',
  playCountDesc: 'Reproducciones (más escuchados primero)',
  playCountAsc: 'Reproducciones (menos escuchados primero)',
  duration: 'Duración (más cortos primero)',
  durationDesc: 'Duración (más largos primero)',
  random: 'Al azar',
};

function describeRule(r: RuleNode): string {
  if ('rules' in r) return `(${describeRules(r.match, r.rules)})`;
  const value = isRelativeDateOp(r.op)
    ? `${r.value} ${DATE_UNITS[(r.value2 || 'days') as keyof typeof DATE_UNITS]}`
    : r.op === 'between'
      ? `${r.value} y ${r.value2}`
      : r.field === 'topTracks'
        ? TOP_RANGES[r.value as keyof typeof TOP_RANGES]
        : r.value;
  const field = r.field === 'artist' ? 'Artista' : r.field === 'year' ? 'Año' : FIELD_LABELS[r.field];
  return `${field} ${opsFor(r.field)[r.op]} ${value}`;
}

const describeRules = (match: Criteria['match'], rules: RuleNode[]) =>
  rules.map(describeRule).join(match === 'all' ? ' y ' : ' o ');

export function describeCriteria({ match, rules, sort, limit, limitUnit = 'tracks' }: Criteria): string {
  const extras = [
    sort !== 'source' && `Orden: ${SORT_LABELS[sort]}`,
    limit && `máx. ${limit} ${LIMIT_UNITS[limitUnit]}`,
  ].filter(Boolean);
  return [describeRules(match, rules), ...extras].join(' · ');
}
