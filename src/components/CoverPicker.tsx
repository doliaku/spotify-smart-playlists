import { useEffect, useState } from 'react';
import { pickArtwork, renderCover, renderUpload, searchPhotos, type Cover, type CoverMode, type Photo } from '../lib/cover';
import type { MusicProvider, Track } from '../lib/types';

export interface CoverChoice {
  cover?: Cover;
  busy: boolean;
}

interface Props {
  saved: Cover | null;
  title: string;
  era: string;
  /** Matching tracks; undefined while they are loading. */
  tracks?: Track[];
  /** The tracks could not be loaded. */
  failed: boolean;
  suggestion: string;
  artistImage: MusicProvider['artistImage'];
  onChange(choice: CoverChoice): void;
}

const MODES: [CoverMode, string][] = [['auto', 'Portada automática'], ['photo', 'Buscar foto'], ['upload', 'Subir imagen']];

export function CoverPicker({ saved, title, era, tracks, failed, suggestion, artistImage, onChange }: Props) {
  const [mode, setMode] = useState<CoverMode>(saved?.mode ?? 'auto');
  const [auto, setAuto] = useState<string>();
  const [photo, setPhoto] = useState<Photo>();
  const [photoImage, setPhotoImage] = useState<string>();
  const [upload, setUpload] = useState(saved?.mode === 'upload' ? saved.image : undefined);
  const [query, setQuery] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Photo[]>();
  const [working, setWorking] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const caption = title.trim() || 'Nueva playlist';

  useEffect(() => {
    setAuto(undefined);
    if (mode !== 'auto' || !tracks) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      pickArtwork(tracks, artistImage)
        .then((urls) => renderCover(urls, caption, era))
        .then(
          (image) => !cancelled && (setAuto(image), setError('')),
          (e: Error) => !cancelled && setError(e.message),
        );
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [mode, tracks, caption, era, artistImage]);

  useEffect(() => {
    setPhotoImage(undefined);
    if (mode !== 'photo' || !photo) return;
    let cancelled = false;
    setWorking(true);
    renderCover([photo.url], caption, era).then(
      (image) => !cancelled && (setPhotoImage(image), setWorking(false)),
      (e: Error) => !cancelled && (setError(e.message), setWorking(false)),
    );
    return () => {
      cancelled = true;
      setWorking(false);
    };
  }, [mode, photo, caption, era]);

  const kept = saved?.mode === mode ? saved.image : undefined;
  const image = mode === 'auto' ? auto : mode === 'photo' ? photoImage ?? (photo ? undefined : kept) : upload;
  const busy = mode === 'auto' ? !auto && !error && !failed : working;
  const credit = mode !== 'photo' ? undefined : photo?.page ?? saved?.credit;

  useEffect(() => {
    onChange({ busy, cover: image && !busy ? { mode, image, credit } : undefined });
  }, [mode, image, busy, credit, onChange]);

  const search = async () => {
    setSearching(true);
    setError('');
    try {
      setPhotos(await searchPhotos((query ?? suggestion).trim()));
    } catch (e) {
      setPhotos(undefined);
      setError((e as Error).message);
    } finally {
      setSearching(false);
    }
  };

  const choose = async (file: File) => {
    setWorking(true);
    setError('');
    try {
      setUpload(await renderUpload(file));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  };

  return (
    <fieldset className="flex flex-wrap items-start gap-4 rounded-xl border border-line bg-panel p-4 max-sm:p-3">
      <legend className="sr-only">Portada</legend>
      <div className="flex size-40 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-base text-center text-xs text-neutral-500">
        {image ? <img src={image} alt="Vista previa de la portada" className="size-full object-cover" /> : busy ? 'Generando portada…' : 'Sin portada nueva'}
      </div>
      <div className="min-w-60 flex-1 space-y-3">
        <p className="text-sm font-bold">Portada</p>
        <div className="flex flex-wrap gap-2">
          {MODES.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={mode === value} className={mode === value ? 'btn-primary' : 'btn'} onClick={() => (setMode(value), setError(''))}>
              {label}
            </button>
          ))}
        </div>
        {mode === 'auto' && <p className="text-xs text-neutral-500">Con las tapas de los temas que coinciden, el título y la época.</p>}
        {mode === 'photo' && (
          <>
            <div className="flex flex-wrap gap-2">
              <input
                className="field flex-1"
                aria-label="Buscar en Wikimedia Commons"
                value={query ?? suggestion}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  void search();
                }}
              />
              <button type="button" className="btn" disabled={searching || !(query ?? suggestion).trim()} onClick={() => void search()}>
                {searching ? 'Buscando…' : 'Buscar'}
              </button>
            </div>
            {photos && (photos.length ? (
              <div className="flex flex-wrap gap-2">
                {photos.map((p) => (
                  <button key={p.url} type="button" title={p.title} aria-label={p.title} aria-pressed={photo?.url === p.url} onClick={() => (setPhoto(p), setError(''))} className={`size-20 overflow-hidden rounded-md border-2 ${photo?.url === p.url ? 'border-accent' : 'border-line'}`}>
                    <img src={p.url} alt="" crossOrigin="anonymous" className="size-full object-cover" />
                  </button>
                ))}
              </div>
            ) : <p className="text-xs text-neutral-500">Sin fotos para esa búsqueda. Prueba con otras palabras, por ejemplo en inglés.</p>)}
            <p className="text-xs text-neutral-500">
              Fotos de Wikimedia Commons; cada una tiene su licencia y autor.{' '}
              {credit && <a className="underline" href={credit} target="_blank" rel="noopener noreferrer">Ver la de esta foto</a>}
            </p>
          </>
        )}
        {mode === 'upload' && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="file"
              accept="image/*"
              aria-label="Imagen de portada"
              className="max-w-full text-sm"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void choose(file);
              }}
            />
            <button type="button" className="btn" onClick={() => (setUpload(undefined), setMode('auto'))}>
              Volver a la automática
            </button>
          </div>
        )}
        {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
      </div>
    </fieldset>
  );
}
