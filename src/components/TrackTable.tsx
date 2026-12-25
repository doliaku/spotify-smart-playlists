import type { Track } from '../lib/types';

const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

interface Props {
  tracks: Track[];
  withPopularity: boolean;
  withAdded?: boolean;
  emptyMessage?: string;
  onRemoveTrack?: (track: Track) => void;
}

export function TrackTable({ tracks, withPopularity, withAdded, emptyMessage = 'Sin temas.', onRemoveTrack }: Props) {
  if (tracks.length === 0) {
    return <p className="rounded-md border border-dashed border-line p-6 text-center text-sm text-neutral-500">{emptyMessage}</p>;
  }
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="w-full text-left text-sm">
        <thead className="bg-raised text-xs uppercase text-neutral-400">
          <tr>
            {['#', 'Título', 'Artista', 'Álbum', 'Año', 'Duración', ...(withPopularity ? ['Popularidad'] : []), ...(withAdded ? ['Agregado'] : [])].map((h) => (
              <th key={h} className="px-3 py-2 font-semibold">
                {h}
              </th>
            ))}
            {onRemoveTrack && <th scope="col" className="px-3 py-2 text-right font-semibold">Acciones</th>}
          </tr>
        </thead>
        <tbody>
          {tracks.map((t, i) => (
            <tr key={`${t.uri}-${i}`} className="odd:bg-panel hover:bg-accent/10">
              <td className="px-3 py-1.5 text-neutral-500">{i + 1}</td>
              <td className="px-3 py-1.5 font-medium">{t.title}</td>
              <td className="px-3 py-1.5">{t.artists.join(', ')}</td>
              <td className="px-3 py-1.5 text-neutral-400">{t.album}</td>
              <td className="px-3 py-1.5">{t.year ?? '—'}</td>
              <td className="px-3 py-1.5">{clock(t.durationMs)}</td>
              {withPopularity && <td className="px-3 py-1.5">{t.popularity ?? '—'}</td>}
              {withAdded && <td className="px-3 py-1.5">{t.addedAt ? new Date(t.addedAt).toLocaleDateString('es') : '—'}</td>}
              {onRemoveTrack && (
                <td className="px-3 py-1.5 text-right">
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
