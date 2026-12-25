import { useEffect, useMemo, useState } from 'react';
import { eraLabel, readCover, suggestedSearch, type Cover } from '../lib/cover';
import { SpotifyError } from '../lib/errors';
import { LIMIT_UNITS, SORT_LABELS } from '../lib/labels';
import { attachPlayCounts, type PlayHistory } from '../lib/plays';
import { completeRules, evaluate, isRuleComplete, parseLimit, ruleNeeds } from '../lib/rules';
import type { LimitUnit, MusicProvider, PlaylistInfo, SmartPlaylist, SortKey, Track, RuleNode } from '../lib/types';
import { CoverPicker, type CoverChoice } from './CoverPicker';
import { newRule, RuleList } from './RuleList';
import { TrackTable } from './TrackTable';

interface Props {
  initial?: SmartPlaylist;
  sources: PlaylistInfo[];
  provider: MusicProvider;
  playCounts?: PlayHistory['counts'];
  playCountsError?: string;
  paused?: boolean;
  onLoadError?(error: unknown): void;
  revision: number;
  withPopularity: boolean;
  onSave(list: SmartPlaylist, cover?: Cover): void;
  onCancel(): void;
}

const hasValue = (rule: RuleNode): boolean =>
  'rules' in rule ? rule.rules.some(hasValue) : Boolean(rule.value.trim() || (rule.op === 'between' && rule.value2?.trim()));

export function RuleBuilder({ initial, sources, provider, playCounts, playCountsError, paused, onLoadError, revision, withPopularity, onSave, onCancel }: Props) {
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
  const [enriched, setEnriched] = useState<{ from: object; needs: string; tracks: Track[]; error?: string } | null>(null);
  const [savedCover] = useState(() => (initial ? readCover(initial.id) : null));
  const [{ cover, busy: coverBusy }, setCover] = useState<CoverChoice>({ busy: false });
  const change = (patch: Partial<SmartPlaylist>) => setList((l) => ({ ...l, ...patch }));
  // Kept as typed: "0." on the way to "0.5" is not a limit yet.
  const [limitText, setLimitText] = useState(() => String(list.limit ?? ''));
  const changeLimit = (raw: string, limitUnit: LimitUnit = 'tracks') => {
    const limit = parseLimit(raw, limitUnit);
    setLimitText(limitUnit === 'tracks' && limit ? String(limit) : raw);
    change({ limit, limitUnit });
  };
  // Reloads the preview when the source list changes while the editor is open.
  const chosen = sources.find((s) => s.id === list.sourceId);
  const version = `${chosen?.total}:${chosen?.snapshotId}`;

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
  }, [list.sourceId, provider, version, paused, onLoadError, revision]);

  const raw = loaded?.id === list.sourceId ? loaded : null;
  const needed = ruleNeeds(list.rules, list.sort);
  const needs = needed.genre || needed.ranges.length || (needed.playCount && !playCounts) ? JSON.stringify(needed) : '';
  const enriching = Boolean(needs && provider.enrich && raw && !raw.error);

  useEffect(() => {
    if (!enriching || !raw || !provider.enrich) return;
    let cancelled = false;
    provider.enrich(raw.tracks, list.rules, list.sort).then(
      (tracks) => !cancelled && setEnriched({ from: raw, needs, tracks }),
      (e: Error) => {
        if (cancelled) return;
        if (onLoadError && e instanceof SpotifyError && (e.code === 'auth_expired' || e.code === 'rate_limited' || e.code === 'invalid_client')) onLoadError(e);
        else setEnriched({ from: raw, needs, tracks: [], error: e.message });
      },
    );
    return () => void (cancelled = true);
  }, [raw, needs, enriching, provider, onLoadError]);

  const source = !enriching ? raw : enriched?.from === raw && enriched?.needs === needs ? enriched : null;
  const hasRuleValue = list.rules.some(hasValue);
  const complete = list.rules.length > 0 && list.rules.every(isRuleComplete);
  const previewError = needed.playCount ? playCountsError ?? source?.error : source?.error;
  const preview = useMemo(() => {
    if (previewError || !source) return [];
    const tracks = needed.playCount && playCounts ? attachPlayCounts(source.tracks, playCounts) : source.tracks;
    return evaluate(tracks, { ...list, rules: completeRules(list.rules) });
  }, [source, list, needed.playCount, playCounts, previewError]);
  const artists = useMemo(() => [...new Set(source?.tracks.flatMap((t) => t.artists))].sort(), [source]);
  const genres = useMemo(() => [...new Set(source?.tracks.flatMap((t) => t.genres ?? []))].sort(), [source]);
  const hasSource = sources.some((s) => s.id === list.sourceId);
  const badLimit = limitText !== '' && parseLimit(limitText, list.limitUnit) === null;
  const valid = complete && list.name.trim() !== '' && hasSource && !badLimit;
  const era = eraLabel({ match: list.match, rules: completeRules(list.rules) }, preview);
  const focusName = typeof window !== 'undefined' && window.matchMedia('(min-width: 64rem)').matches;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !coverBusy) onSave({ ...list, name: list.name.trim() }, cover);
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

        <RuleList match={list.match} rules={list.rules} withPopularity={withPopularity} onChange={change} />
        <datalist id="genres">
          {genres.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
        <datalist id="artists">
          {artists.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>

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
            min={(list.limitUnit ?? 'tracks') === 'tracks' ? 1 : 0}
            step={(list.limitUnit ?? 'tracks') === 'tracks' ? 1 : 'any'}
            aria-label="Límite"
            aria-invalid={badLimit}
            placeholder="sin límite"
            value={limitText}
            onChange={(e) => changeLimit(e.target.value, list.limitUnit)}
          />
          <select className="field" aria-label="Unidad del límite" value={list.limitUnit ?? 'tracks'} onChange={(e) => changeLimit(limitText, e.target.value as LimitUnit)}>
            {Object.entries(LIMIT_UNITS).map(([unit, label]) => (
              <option key={unit} value={unit}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <p className="text-xs text-neutral-500">
          El año es el de publicación del álbum en Spotify: una remasterización o compilado puede figurar con un año posterior.
        </p>
        {needed.genre && (
          <p className="text-xs text-neutral-500">
            Los géneros son los del artista, casi siempre en inglés, y en Spotify se consultan en MusicBrainz: algunos artistas pueden no tener ninguno.
          </p>
        )}
        {needed.ranges.length > 0 && (
          <p className="text-xs text-neutral-500">“Tus más escuchados” son tus primeros 50 temas de cada período según Spotify.</p>
        )}
      </div>

      <CoverPicker
        saved={savedCover}
        title={list.name}
        era={era}
        tracks={source && !previewError ? preview : undefined}
        failed={Boolean(previewError || paused)}
        suggestion={suggestedSearch(list)}
        artistImage={provider.artistImage}
        onChange={setCover}
      />

      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={!valid || coverBusy}>
          {initial ? 'Guardar cambios' : 'Crear playlist'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancelar
        </button>
        {!valid && (
          <span className="text-sm text-neutral-400">
            {!hasSource
              ? 'Elige una lista origen para guardarla.'
              : badLimit
                ? `El límite debe ser ${(list.limitUnit ?? 'tracks') === 'tracks' ? 'un número entero de 1 o más' : 'mayor que 0'}, o quedar vacío para no limitar.`
              : !hasRuleValue && !list.name.trim()
                ? 'Para guardar la playlist, escribe un nombre y completa todas las reglas.'
                : complete
                  ? 'Ponle un nombre para guardarla.'
                  : 'Completa todas las reglas para guardarla.'}
          </span>
        )}
        <span className="text-sm text-neutral-400" role="status">
          {previewError ?? (source ? hasRuleValue && `Vista previa: ${preview.length} de ${source.tracks.length} temas` : (raw ? 'Consultando datos para las reglas…' : 'Cargando lista origen…'))}
        </span>
      </div>
      {(source || !hasRuleValue) && (
        <TrackTable
          tracks={preview}
          provider={provider}
          playCounts={playCounts}
          withPopularity={withPopularity}
          withAdded
          emptyMessage={hasRuleValue ? undefined : 'Escribe un valor en las reglas para ver los temas que coinciden.'}
        />
      )}
    </form>
  );
}
