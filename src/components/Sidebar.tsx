import type { PlaylistInfo, SmartPlaylist } from '../lib/types';
import { LIKED_ID } from '../lib/types';

export type Selection = { kind: 'source' | 'smart'; id: string };

interface Props {
  sources: PlaylistInfo[];
  smart: SmartPlaylist[];
  selection: Selection | null;
  canCreate: boolean;
  onSelect(selection: Selection): void;
  onNew(): void;
}

export function Sidebar({ sources, smart, selection, canCreate, onSelect, onNew }: Props) {
  const item = (kind: Selection['kind'], id: string, icon: string, name: string, count?: number, failed?: boolean) => (
    <li key={id}>
      <button
        className={`flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm ${
          selection?.kind === kind && selection.id === id ? 'bg-accent/20 text-white' : 'hover:bg-raised'
        }`}
        onClick={() => onSelect({ kind, id })}
      >
        <span className="w-4 text-center text-accent">{icon}</span>
        <span className="flex-1 truncate">{name}</span>
        {failed && <span title="Error al sincronizar">⚠️</span>}
        <span className="text-xs text-neutral-500">{count}</span>
      </button>
    </li>
  );
  const heading = 'mb-1 px-2 text-xs font-semibold uppercase tracking-widest text-neutral-500';

  return (
    <nav className="shrink-0 space-y-5 overflow-y-auto border-b border-line bg-panel p-3 lg:w-64 lg:border-r lg:border-b-0">
      <div>
        <h2 className={heading}>Playlists inteligentes</h2>
        <ul>{smart.map((s) => item('smart', s.id, '⚙', s.name, s.trackCount, Boolean(s.error)))}</ul>
        <button className="btn-primary mt-2 w-full" onClick={onNew} disabled={!canCreate}>
          + Nueva
        </button>
      </div>
      <div>
        <h2 className={heading}>Listas origen</h2>
        <ul>{sources.map((p) => item('source', p.id, p.id === LIKED_ID ? '★' : '♪', p.name, p.total))}</ul>
      </div>
    </nav>
  );
}
