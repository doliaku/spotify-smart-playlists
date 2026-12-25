import { useState } from 'react';
import { addToDemoPlaylist, demoTracks, type DemoLibrary } from '../lib/demo';
import { evaluate } from '../lib/rules';
import type { SmartPlaylist, Track } from '../lib/types';
import { Modal } from './Modal';

interface Props {
  library: DemoLibrary;
  smart: SmartPlaylist[];
  initialPlaylistId?: string;
  preferredSmartId?: string;
  onAdd(playlistId: string, track: Track): void;
  onClose(): void;
}

const CUSTOM = 'custom';

export function AddTrackModal({ library, smart, initialPlaylistId, preferredSmartId, onAdd, onClose }: Props) {
  const sources = library.playlists.filter((p) => !p.managed);
  const [playlistId, setPlaylistId] = useState(() => sources.find((p) => p.id === initialPlaylistId)?.id ?? sources[0].id);
  const [choice, setChoice] = useState('');
  const [form, setForm] = useState({ title: '', artist: '', album: '', year: '', duration: '3:30' });

  const playlist = sources.find((p) => p.id === playlistId)!;
  const available = library.catalog
    .filter((t) => !playlist.trackIds.includes(t.id))
    .sort((a, b) => a.artists[0].localeCompare(b.artists[0], 'es'));
  const smartForSource = smart.filter((s) => s.sourceId === playlistId);
  const preferred = smartForSource.find((s) => s.id === preferredSmartId);
  // Date rules are checked as if the track were being added now.
  const matches = (track: Track, list: SmartPlaylist) =>
    evaluate([{ ...track, addedAt: new Date().toISOString() }], { ...list, limit: null }).length > 0;
  const selected =
    choice ||
    (preferred && available.find((t) => matches(t, preferred)))?.id ||
    available.find((t) => smartForSource.some((s) => matches(t, s)))?.id ||
    available[0]?.id ||
    CUSTOM;

  const custom = (): Track | null => {
    const duration = /^(\d+):([0-5]\d)$/.exec(form.duration.trim());
    if (!form.title.trim() || !form.artist.trim() || !/^\d{4}$/.test(form.year) || !duration) return null;
    const id = `demo-custom-${crypto.randomUUID()}`;
    return {
      id,
      uri: `demo:track:${id}`,
      title: form.title.trim(),
      artists: [form.artist.trim()],
      album: form.album.trim(),
      year: Number(form.year),
      durationMs: (Number(duration[1]) * 60 + Number(duration[2])) * 1000,
      popularity: 50,
    };
  };
  const track = selected === CUSTOM ? custom() : library.catalog.find((t) => t.id === selected)!;
  const nextSource = track ? demoTracks(addToDemoPlaylist(library, playlistId, track), playlistId) : [];
  const holds = (tracks: Track[]) => tracks.some((t) => t.uri === track?.uri);
  const matching = track ? smartForSource.filter((s) => matches(track, s)) : [];
  const entering = matching.filter((s) => holds(evaluate(nextSource, s)));
  const cut = matching.filter((s) => !entering.includes(s));
  const names = (lists: SmartPlaylist[]) => lists.map((s) => s.name).join(', ');
  const verdict = [
    entering.length && `Entrará en: ${names(entering)}`,
    cut.length && `Cumple las reglas, pero queda fuera por el límite de: ${names(cut)}`,
  ]
    .filter(Boolean)
    .join('. ');
  const fields = [
    ['title', 'Título'],
    ['artist', 'Artista / Banda'],
    ['album', 'Álbum (opcional)'],
    ['year', 'Año'],
    ['duration', 'Duración (m:ss)'],
  ] as const;

  return (
    <Modal title="Agregar tema a la lista origen" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (track) onAdd(playlistId, track);
        }}
      >
        <label className="flex flex-col gap-1 text-xs text-neutral-400">
          Lista origen
          <select className="field" value={playlistId} onChange={(e) => (setPlaylistId(e.target.value), setChoice(''))}>
            {sources.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-neutral-400">
          Tema
          <select className="field" value={selected} onChange={(e) => setChoice(e.target.value)}>
            {available.map((t) => (
              <option key={t.id} value={t.id}>
                {t.artists[0]} — {t.title} ({t.year})
              </option>
            ))}
            <option value={CUSTOM}>Otro tema (escribirlo a mano)…</option>
          </select>
        </label>
        {selected === CUSTOM && (
          <div className="grid grid-cols-2 gap-2">
            {fields.map(([key, label]) => (
              <input key={key} className="field" aria-label={label} placeholder={label} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            ))}
          </div>
        )}
        <p className="text-sm text-neutral-400" role="status">
          {!track
            ? 'Completa título, artista, año y duración.'
            : verdict || 'No cumple las reglas de ninguna playlist inteligente de esta lista.'}
        </p>
        <button className="btn-primary" disabled={!track}>
          Agregar
        </button>
      </form>
    </Modal>
  );
}
