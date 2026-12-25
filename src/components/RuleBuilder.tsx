import { useEffect, useMemo, useState } from 'react';
import { FIELD_LABELS, opsFor, SORT_LABELS } from '../lib/labels';
import { SpotifyError } from '../lib/errors';
import { evaluate, isRuleComplete, isTextField } from '../lib/rules';
import type { MusicProvider, PlaylistInfo, Rule, SmartPlaylist, SortKey, Track } from '../lib/types';
import { TrackTable } from './TrackTable';

interface Props {
  initial?: SmartPlaylist;
  sources: PlaylistInfo[];
  provider: MusicProvider;
  paused?: boolean;
  onLoadError?(error: unknown): void;
  revision: number;
  withPopularity: boolean;
  onSave(list: SmartPlaylist): void;
  onCancel(): void;
}

const newRule = (): Rule => ({ id: crypto.randomUUID(), field: 'artist', op: 'contains', value: '' });

const placeholder = (field: Rule['field']) =>
  field === 'year' ? '1985' : field === 'duration' ? '3:30' : field === 'popularity' ? '0-100' : 'Soda Stereo';

export function RuleBuilder({ initial, sources, provider, paused, onLoadError, revision, withPopularity, onSave, onCancel }: Props) {
  const [list, setList] = useState<SmartPlaylist>(
    () =>
      initial ?? {
        id: crypto.randomUUID(),
        name: '',
        sourceId: sources[0]?.id ?? '',
        match: 'all',
        rules: [newRule()],
        sort: 'source',
        limit: null,
      },
  );
  const [loaded, setLoaded] = useState<{ id: string; tracks: Track[]; error?: string } | null>(null);
  const change = (patch: Partial<SmartPlaylist>) => setList((l) => ({ ...l, ...patch }));
  const changeRule = (id: string, patch: Partial<Rule>) =>
    change({ rules: list.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) });

  useEffect(() => {
    if (paused) return;
    let cancelled = false;
    const id = list.sourceId;
    provider.getTracks(id).then(
      (tracks) => !cancelled && setLoaded({ id, tracks }),
      (e: Error) => {
        if (cancelled) return;
        if (onLoadError && e instanceof SpotifyError && (e.code === 'auth_expired' || e.code === 'rate_limited' || e.code === 'invalid_client')) onLoadError(e);
        else setLoaded({ id, tracks: [], error: e.message });
      },
    );
    return () => void (cancelled = true);
  }, [list.sourceId, provider, paused, onLoadError, revision]);

  const source = loaded?.id === list.sourceId ? loaded : null;
  const hasRuleValue = list.rules.some((rule) => rule.value.trim() || (rule.op === 'between' && rule.value2?.trim()));
  const complete = list.rules.length > 0 && list.rules.every(isRuleComplete);
  const preview = useMemo(
    () => evaluate(source?.tracks ?? [], { ...list, rules: list.rules.filter(isRuleComplete) }),
    [source, list],
  );
  const artists = useMemo(() => [...new Set(source?.tracks.flatMap((t) => t.artists))].sort(), [source]);
  const hasSource = sources.some((s) => s.id === list.sourceId);
  const valid = complete && list.name.trim() !== '' && hasSource;
  const focusName = typeof window !== 'undefined' && window.matchMedia('(min-width: 64rem)').matches;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave({ ...list, name: list.name.trim() });
      }}
    >
      <h2 className="text-2xl font-bold">{initial ? 'Editar' : 'Nueva'} playlist inteligente</h2>
      <div className="space-y-4 rounded-xl border border-line bg-panel p-4 max-sm:space-y-3 max-sm:p-3">
        <div className="flex flex-wrap gap-4 max-sm:flex-col">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-neutral-400">
            Nombre
            <input className="field" value={list.name} onChange={(e) => change({ name: e.target.value })} placeholder="Charly en los 80" autoFocus={focusName} />
          </label>
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-neutral-400">
            Lista origen
            <select className="field" value={list.sourceId} onChange={(e) => change({ sourceId: e.target.value })}>
              {!hasSource && (
                <option value={list.sourceId} disabled>
                  Elige una lista
                </option>
              )}
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.total})
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex items-center gap-2 text-sm max-sm:flex-wrap">
          Si cumple
          <span>
            <select className="field" aria-label="Combinar reglas" value={list.match} onChange={(e) => change({ match: e.target.value as 'all' | 'any' })}>
              <option value="all">todas las reglas</option>
              <option value="any">al menos una regla</option>
            </select>:
          </span>
        </div>

        {list.rules.map((rule) => (
          <div key={rule.id} className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:grid-cols-2 max-sm:rounded-lg max-sm:border max-sm:border-line max-sm:p-2">
            <select
              className="field"
              aria-label="Campo"
              value={rule.field}
              onChange={(e) => {
                const field = e.target.value as Rule['field'];
                const op = isTextField(field) ? 'contains' : field === 'year' ? 'between' : 'after';
                changeRule(rule.id, { field, op, value: '', value2: '' });
              }}
            >
              {Object.entries(FIELD_LABELS)
                .filter(([field]) => withPopularity || field !== 'popularity')
                .map(([field, label]) => (
                  <option key={field} value={field}>
                    {label}
                  </option>
                ))}
            </select>
            <select className="field" aria-label="Condición" value={rule.op} onChange={(e) => changeRule(rule.id, { op: e.target.value as Rule['op'] })}>
              {Object.entries(opsFor(rule.field)).map(([op, label]) => (
                <option key={op} value={op}>
                  {label}
                </option>
              ))}
            </select>
            <div className="max-sm:col-span-2 max-sm:flex max-sm:items-center max-sm:gap-2 sm:contents">
              <input
                className="field w-44 flex-1"
                aria-label="Valor"
                list={rule.field === 'artist' ? 'artists' : undefined}
                value={rule.value}
                placeholder={placeholder(rule.field)}
                onChange={(e) => changeRule(rule.id, { value: e.target.value })}
              />
              {rule.op === 'between' && (
                <>
                  <span className="text-sm">y</span>
                  <input
                    className="field w-28 max-sm:flex-1"
                    aria-label="Valor final"
                    value={rule.value2 ?? ''}
                    placeholder={rule.field === 'year' ? '1989' : placeholder(rule.field)}
                    onChange={(e) => changeRule(rule.id, { value2: e.target.value })}
                  />
                </>
              )}
              <button type="button" className="btn max-sm:shrink-0" aria-label="Quitar regla" disabled={list.rules.length === 1} onClick={() => change({ rules: list.rules.filter((r) => r.id !== rule.id) })}>
                −
              </button>
            </div>
          </div>
        ))}
        <datalist id="artists">
          {artists.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
        <button type="button" className="btn" onClick={() => change({ rules: [...list.rules, newRule()] })}>
          + Agregar regla
        </button>

        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4 text-sm">
          Ordenar por
          <select className="field max-sm:w-full" aria-label="Orden" value={list.sort} onChange={(e) => change({ sort: e.target.value as SortKey })}>
            {Object.entries(SORT_LABELS)
              .filter(([key]) => withPopularity || key !== 'popularity')
              .map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
          </select>
          <span className="sm:ml-3">Limitar a</span>
          <input
            className="field w-24"
            type="number"
            min={1}
            aria-label="Límite de temas"
            placeholder="sin límite"
            value={list.limit ?? ''}
            onChange={(e) => change({ limit: Number(e.target.value) >= 1 ? Math.floor(Number(e.target.value)) : null })}
          />
          temas
        </div>
        <p className="text-xs text-neutral-500">
          El año es el de publicación del álbum en Spotify: una remasterización o compilado puede figurar con un año posterior.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={!valid}>
          {initial ? 'Guardar cambios' : 'Crear playlist'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancelar
        </button>
        {!valid && (
          <span className="text-sm text-neutral-400">
            {!hasSource
              ? 'Elige una lista origen para guardarla.'
              : !hasRuleValue && !list.name.trim()
                ? 'Para guardar la playlist, escribe un nombre y completa todas las reglas.'
                : complete
                  ? 'Ponle un nombre para guardarla.'
                  : 'Completa todas las reglas para guardarla.'}
          </span>
        )}
        <span className="text-sm text-neutral-400" role="status">
          {source?.error ?? (source ? hasRuleValue && `Vista previa: ${preview.length} de ${source.tracks.length} temas` : 'Cargando lista origen…')}
        </span>
      </div>
      {(source || !hasRuleValue) && (
        <TrackTable
          tracks={preview}
          withPopularity={withPopularity}
          emptyMessage={hasRuleValue ? undefined : 'Escribe un valor en las reglas para ver los temas que coinciden.'}
        />
      )}
    </form>
  );
}
