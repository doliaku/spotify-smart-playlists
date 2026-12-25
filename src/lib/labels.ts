import { isTextField } from './rules';
import type { Criteria, Rule, SortKey } from './types';

export const FIELD_LABELS: Record<Rule['field'], string> = {
  artist: 'Artista / Banda',
  year: 'Año / Época',
  title: 'Título',
  album: 'Álbum',
  popularity: 'Popularidad',
  duration: 'Duración',
};

export const TEXT_OPS = {
  is: 'es',
  isNot: 'no es',
  contains: 'contiene',
  notContains: 'no contiene',
  startsWith: 'empieza con',
} as const;

export const NUMBER_OPS = {
  equals: 'es igual a',
  before: 'es menor que',
  after: 'es mayor que',
  between: 'está entre',
} as const;

const YEAR_OPS = { ...NUMBER_OPS, equals: 'es', before: 'es antes de', after: 'es después de' };

export const opsFor = (field: Rule['field']): Record<string, string> =>
  isTextField(field) ? TEXT_OPS : field === 'year' ? YEAR_OPS : NUMBER_OPS;

export const SORT_LABELS: Record<SortKey, string> = {
  source: 'Orden de la lista origen',
  yearAsc: 'Año (más antiguos primero)',
  yearDesc: 'Año (más nuevos primero)',
  title: 'Título',
  artist: 'Artista',
  popularity: 'Popularidad',
  duration: 'Duración',
};

export function describeCriteria({ match, rules, sort, limit }: Criteria): string {
  const text = rules
    .map((r) => {
      const value = r.op === 'between' ? `${r.value} y ${r.value2}` : r.value;
      const field = r.field === 'artist' ? 'Artista' : r.field === 'year' ? 'Año' : FIELD_LABELS[r.field];
      return `${field} ${opsFor(r.field)[r.op]} ${value}`;
    })
    .join(match === 'all' ? ' y ' : ' o ');
  const extras = [sort !== 'source' && `Orden: ${SORT_LABELS[sort]}`, limit && `máx. ${limit} temas`].filter(Boolean);
  return [text, ...extras].join(' · ');
}
