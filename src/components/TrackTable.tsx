import { useEffect, useState } from 'react';
import { TOP_RANGES } from '../lib/rules';
import type { MusicProvider, TopRange, Track } from '../lib/types';

const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

const SHORT_RANGES: Record<TopRange, string> = { short_term: '4 sem', medium_term: '6 m', long_term: 'siempre' };

/** Fills in what the list itself doesn't bring, after the table is already on screen. */
function useColumn<K extends 'genres' | 'topRanks'>(
  tracks: Track[],
  key: K,
  lookup: ((tracks: Track[]) => Promise<Track[]>) | undefined,
) {
  // Kept by URI, so a reloaded list doesn't blank the column.
  const [found, setFound] = useState(() => new Map<string, Track[K]>());
  const [failed, setFailed] = useState<Track[] | null>(null);
  useEffect(() => {
    if (!lookup || tracks.length === 0) return;
    let cancelled = false;
    lookup(tracks).then(
      (result) => !cancelled && setFound((old) => new Map([...old, ...result.map((t) => [t.uri, t[key]] as const)])),
      () => !cancelled && setFailed(tracks),
    );
    return () => void (cancelled = true);
  }, [tracks, lookup]);
  return (t: Track): { value: Track[K]; loading: boolean } => {
    const value = t[key] ?? found.get(t.uri);
    return { value, loading: !value && Boolean(lookup) && failed !== tracks };
  };
}

function genreCell({ value, loading }: { value?: string[]; loading: boolean }) {
  if (value?.length) return <span title={value.join(', ')}>{value.slice(0, 2).join(', ')}</span>;
  return loading ? '…' : '—';
}

function rankCell({ value, loading }: { value?: Track['topRanks']; loading: boolean }) {
  const ranks = (Object.keys(TOP_RANGES) as TopRange[]).flatMap((range) => (value?.[range] ? [{ range, rank: value[range] }] : []));
  if (ranks.length === 0) return loading ? '…' : '—';
  const best = ranks.reduce((a, b) => (b.rank < a.rank ? b : a));
  return (
    <span title={ranks.map((r) => `${TOP_RANGES[r.range]}: #${r.rank}`).join(' · ')}>
      #{best.rank} ({SHORT_RANGES[best.range]})
    </span>
  );
}

interface Props {
  tracks: Track[];
  provider?: MusicProvider;
  withPopularity: boolean;
  withAdded?: boolean;
  emptyMessage?: string;
  onRemoveTrack?: (track: Track) => void;
}

export function TrackTable({ tracks, provider, withPopularity, withAdded, emptyMessage = 'Sin temas.', onRemoveTrack }: Props) {
  const genres = useColumn(tracks, 'genres', provider?.withGenres);
  const ranks = useColumn(tracks, 'topRanks', provider?.withTopRanks);
  if (tracks.length === 0) {
    return <p className="rounded-md border border-dashed border-line p-6 text-center text-sm text-neutral-500">{emptyMessage}</p>;
  }
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table role="table" aria-label="Temas" className="w-full text-left text-sm max-sm:block">
        <thead role="rowgroup" className="bg-raised text-xs uppercase text-neutral-400 max-sm:sr-only">
          <tr role="row">
            {['#', 'Título', 'Artista', 'Álbum', 'Año', 'Duración', 'Género', 'Puesto en Tus más escuchados', ...(withPopularity ? ['Popularidad'] : []), ...(withAdded ? ['Agregado'] : [])].map((h) => (
              <th key={h} role="columnheader" scope="col" className="px-3 py-2 font-semibold">
                {h}
              </th>
            ))}
            {onRemoveTrack && <th role="columnheader" scope="col" className="px-3 py-2 text-right font-semibold">Acciones</th>}
          </tr>
        </thead>
        <tbody role="rowgroup" className="max-sm:block">
          {tracks.map((t, i) => (
            <tr key={`${t.uri}-${i}`} role="row" className="odd:bg-panel hover:bg-accent/10 max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:gap-x-3 max-sm:px-3 max-sm:py-2 max-sm:[overflow-wrap:anywhere]">
              <td role="cell" className="text-neutral-500 max-sm:row-span-3 sm:px-3 sm:py-1.5">{i + 1}</td>
              <td role="cell" className="font-medium max-sm:col-start-2 max-sm:row-start-1 sm:px-3 sm:py-1.5">{t.title}</td>
              <td role="cell" className="max-sm:col-start-2 max-sm:row-start-2 sm:px-3 sm:py-1.5">{t.artists.join(', ')}</td>
              <td role="cell" className="text-neutral-400 max-sm:col-start-2 max-sm:row-start-3 sm:px-3 sm:py-1.5">{t.album}</td>
              <td role="cell" className="max-sm:col-start-3 max-sm:row-start-2 max-sm:text-right max-sm:text-neutral-400 sm:px-3 sm:py-1.5">{t.year ?? '—'}</td>
              <td role="cell" className="max-sm:col-start-3 max-sm:row-start-1 max-sm:text-right sm:px-3 sm:py-1.5">{clock(t.durationMs)}</td>
              <td role="cell" className="max-sm:col-start-2 max-sm:row-start-4 max-sm:text-xs max-sm:text-neutral-400 sm:px-3 sm:py-1.5">
                <span aria-hidden="true" className="sm:hidden">Género: </span>{genreCell(genres(t))}
              </td>
              <td role="cell" className="max-sm:col-start-2 max-sm:row-start-5 max-sm:text-xs max-sm:text-neutral-400 sm:px-3 sm:py-1.5">
                <span aria-hidden="true" className="sm:hidden">Puesto en Tus más escuchados: </span>{rankCell(ranks(t))}
              </td>
              {withPopularity && (
                <td role="cell" className="max-sm:col-start-2 max-sm:row-start-6 max-sm:text-xs max-sm:text-neutral-400 sm:px-3 sm:py-1.5">
                  <span aria-hidden="true" className="sm:hidden">Popularidad: </span>{t.popularity ?? '—'}
                </td>
              )}
              {withAdded && (
                <td role="cell" className="max-sm:col-start-2 max-sm:row-start-7 max-sm:text-xs max-sm:text-neutral-400 sm:px-3 sm:py-1.5">
                  <span aria-hidden="true" className="sm:hidden">Agregado: </span>{t.addedAt ? new Date(t.addedAt).toLocaleDateString('es') : '—'}
                </td>
              )}
              {onRemoveTrack && (
                <td role="cell" className="text-right max-sm:col-start-3 max-sm:row-span-2 max-sm:row-start-3 max-sm:self-end sm:px-3 sm:py-1.5">
                  <button type="button" className="btn" aria-label={`Quitar de la lista: ${t.title}`} onClick={() => onRemoveTrack(t)}>
                    Quitar
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
