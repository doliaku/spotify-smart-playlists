import { useId, useRef, useState } from 'react';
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
  const [expanded, setExpanded] = useState(false);
  const listsId = useId();
  const toggleButton = useRef<HTMLButtonElement>(null);
  const choose = (action: () => void) => {
    setExpanded(false);
    if (expanded && toggleButton.current?.getClientRects().length) {
      toggleButton.current.focus({ preventScroll: true });
      if (typeof window !== 'undefined') window.scrollTo?.(0, 0);
    }
    action();
  };
  const item = (kind: Selection['kind'], id: string, icon: string, name: string, count?: number, failed?: boolean) => (
    <li key={id}>
      <button
        className={`flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm max-lg:min-h-11 ${
          selection?.kind === kind && selection.id === id ? 'bg-accent/20 text-white' : 'hover:bg-raised'
        }`}
        onClick={() => choose(() => onSelect({ kind, id }))}
      >
        <span className="w-4 text-center text-accent">{icon}</span>
        <span className="min-w-0 flex-1 max-lg:[overflow-wrap:anywhere] lg:truncate">{name}</span>
        {failed && <span title="Error al sincronizar">⚠️</span>}
        <span className="text-xs text-neutral-500">{count}</span>
      </button>
    </li>
  );
  const heading = 'mb-1 px-2 text-xs font-semibold uppercase tracking-widest text-neutral-500';

  return (
    <nav className="shrink-0 overflow-y-auto border-b border-line bg-panel p-3 lg:w-64 lg:border-r lg:border-b-0">
      <div className="flex gap-2 lg:hidden">
        <button ref={toggleButton} className="btn flex-1" aria-expanded={expanded} aria-controls={listsId} onClick={() => setExpanded(!expanded)}>
          Listas <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
        </button>
        <a className="btn flex-1" href="#activity" onClick={() => setExpanded(false)}>Actividad</a>
      </div>
      <div id={listsId} className={`space-y-5 max-lg:pt-3 ${expanded ? '' : 'max-lg:hidden'}`}>
        <div>
          <h2 className={heading}>Playlists inteligentes</h2>
          <ul>{smart.map((s) => item('smart', s.id, '⚙', s.name, s.trackCount, Boolean(s.error)))}</ul>
          <button className="btn-primary mt-2 w-full" onClick={() => choose(onNew)} disabled={!canCreate}>
            + Nueva
          </button>
        </div>
        <div>
          <h2 className={heading}>Listas origen</h2>
          <ul>{sources.map((p) => item('source', p.id, p.id === LIKED_ID ? '★' : '♪', p.name, p.total))}</ul>
        </div>
      </div>
    </nav>
  );
}
