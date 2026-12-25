import type { LogEntry } from '../lib/types';

const color = { created: 'text-accent', updated: 'text-sky-400', error: 'text-red-400' };

export function SyncLog({ entries }: { entries: LogEntry[] }) {
  return (
    <aside id="activity" className="shrink-0 overflow-y-auto border-t border-line bg-panel p-3 max-lg:max-h-64 lg:w-64 lg:border-t-0 lg:border-l">
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-widest text-neutral-500">Actividad</h2>
      {entries.length === 0 && <p className="text-sm text-neutral-500">Sin cambios todavía.</p>}
      <ul className="space-y-2">
        {entries.map((e) => (
          <li key={e.id} className="text-sm">
            <div className="flex justify-between gap-2">
              <b className={`min-w-0 max-lg:[overflow-wrap:anywhere] lg:truncate ${color[e.kind]}`}>{e.playlistName}</b>
              <time className="shrink-0 text-xs text-neutral-500">{new Date(e.at).toLocaleTimeString('es')}</time>
            </div>
            <div className="text-neutral-400">{e.message}</div>
          </li>
        ))}
      </ul>
    </aside>
  );
}
