import { SpotifyError } from './errors';
import { load, save } from './storage';
import type { MusicProvider, Rule, RuleNode, SmartPlaylist, Track } from './types';

export const COVER_SIZE = 640;
/** Spotify's limit applies to the Base64 body it receives. */
export const MAX_COVER_BYTES = 256 * 1024;
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const IMAGE_TIMEOUT_MS = 10_000;

export type CoverMode = 'auto' | 'photo' | 'upload';

export interface Cover {
  mode: CoverMode;
  /** JPEG data URL. */
  image: string;
  /** Wikimedia Commons page of the photo used. */
  credit?: string;
  /** Spotify playlist that already has this image. */
  uploadedTo?: string;
}

export interface Photo {
  url: string;
  title: string;
  page: string;
}

const key = (listId: string) => `cover.${listId}`;

export const readCover = (listId: string) =>
  typeof localStorage === 'undefined' ? null : load<Cover | null>(key(listId), () => null);

export function writeCover(listId: string, cover: Cover) {
  const old = readCover(listId);
  save(key(listId), { ...cover, uploadedTo: old?.image === cover.image ? old.uploadedTo : undefined });
}

export const removeCover = (listId: string) => localStorage.removeItem(`ssp.${key(listId)}`);

export const base64Of = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(',') + 1);

/** Lowers the quality, then the size, until the image fits. */
export function compressJpeg(render: (size: number) => (quality: number) => string) {
  for (const size of [COVER_SIZE, 480, 320, 200]) {
    const encode = render(size);
    for (const quality of [0.92, 0.84, 0.76, 0.66, 0.56, 0.45]) {
      const url = encode(quality);
      if (url.startsWith('data:image/jpeg') && base64Of(url).length <= MAX_COVER_BYTES) return url;
    }
  }
  throw new Error('No se pudo reducir la imagen a menos de 256 KB.');
}

const span = (from: number, to: number) => {
  if (from === to) return String(from);
  if (from % 10 === 0 && to === from + 9) return `Años ${from < 2000 ? from % 100 : from}`;
  return `${from}–${to}`;
};

/** The period the rules ask for, or else the one the matching tracks cover. */
export function eraLabel({ match, rules }: { match: 'all' | 'any'; rules: RuleNode[] }, tracks: Track[]) {
  if (match === 'all' || rules.length === 1) {
    for (const rule of rules) {
      if ('rules' in rule || rule.field !== 'year') continue;
      const from = Number(rule.value);
      const to = Number(rule.op === 'between' ? rule.value2 : rule.value);
      if ((rule.op === 'equals' || rule.op === 'between') && from > 0 && to > 0) {
        return span(Math.min(from, to), Math.max(from, to));
      }
    }
  }
  const years = tracks.flatMap((t) => t.year ?? []);
  return years.length ? span(Math.min(...years), Math.max(...years)) : '';
}

/** What to look for in the photo search: the artist or genre of the rules, else the name. */
export function suggestedSearch({ name, rules }: Pick<SmartPlaylist, 'name' | 'rules'>) {
  const flat = (nodes: RuleNode[]): Rule[] => nodes.flatMap((n) => ('rules' in n ? flat(n.rules) : n));
  const wanted = flat(rules).filter((r) => r.value.trim() && ['contains', 'is', 'startsWith'].includes(r.op));
  return (wanted.find((r) => r.field === 'artist') ?? wanted.find((r) => r.field === 'genre'))?.value.trim() ?? name.trim();
}

/** The artist's photo when there is only one, otherwise up to four album covers. */
export async function pickArtwork(tracks: Track[], artistImage?: MusicProvider['artistImage']) {
  const artists = new Set(tracks.map((t) => t.artistIds?.[0] || t.artists[0]));
  const id = tracks[0]?.artistIds?.[0];
  if (artists.size === 1 && id && artistImage) {
    const photo = await artistImage(id).catch(() => undefined);
    if (photo) return [photo];
  }
  const covers = [...new Set(tracks.flatMap((t) => t.albumImageUrl ?? []))];
  return covers.slice(0, covers.length >= 4 ? 4 : 1);
}

export async function searchPhotos(query: string, fetcher: typeof fetch = (...args) => fetch(...args)): Promise<Photo[]> {
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: '6',
    gsrlimit: '6',
    prop: 'imageinfo',
    iiprop: 'url|mime',
    iiurlwidth: String(COVER_SIZE),
    format: 'json',
    origin: '*',
  });
  const response = await fetcher(`${COMMONS}?${params}`).catch(() => null);
  const data = await response?.json().catch(() => null);
  // Wikimedia reports a busy search as an error inside a 200.
  if (!response?.ok || !data || data.error) throw new Error('Wikimedia no respondió. Vuelve a intentar en unos segundos.');
  return Object.values<any>(data.query?.pages ?? {})
    .sort((a, b) => a.index - b.index)
    .flatMap((page) => {
      const info = page.imageinfo?.[0];
      return info?.thumburl && ['image/jpeg', 'image/png'].includes(info.mime)
        ? [{ url: info.thumburl, title: page.title.replace(/^File:|\.\w+$/g, ''), page: info.descriptionurl }]
        : [];
    })
    .slice(0, 4);
}

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    const timer = setTimeout(() => reject(new Error('La imagen tardó demasiado.')), IMAGE_TIMEOUT_MS);
    // Without CORS the canvas could not be exported.
    image.crossOrigin = 'anonymous';
    image.onload = () => (clearTimeout(timer), resolve(image));
    image.onerror = () => (clearTimeout(timer), reject(new Error('No se pudo abrir la imagen.')));
    image.src = url;
  });
}

/** Fills the box, cropping the centre of the image. */
function drawCropped(ctx: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, side: number) {
  const crop = Math.min(image.naturalWidth, image.naturalHeight);
  ctx.drawImage(image, (image.naturalWidth - crop) / 2, (image.naturalHeight - crop) / 2, crop, crop, x, y, side, side);
}

function toJpeg(paint: (ctx: CanvasRenderingContext2D) => void) {
  return compressJpeg((size) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.scale(size / COVER_SIZE, size / COVER_SIZE);
    paint(ctx);
    return (quality) => canvas.toDataURL('image/jpeg', quality);
  });
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number) {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const joined = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
    if (lines.length && ctx.measureText(joined).width <= width) lines[lines.length - 1] = joined;
    else lines.push(word);
  }
  return lines;
}

function drawCaption(ctx: CanvasRenderingContext2D, title: string, era: string) {
  const shade = ctx.createLinearGradient(0, COVER_SIZE * 0.35, 0, COVER_SIZE);
  shade.addColorStop(0, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.92)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, COVER_SIZE, COVER_SIZE);

  const width = COVER_SIZE - 80;
  let size = 76;
  let lines: string[];
  do {
    ctx.font = `800 ${size}px system-ui, sans-serif`;
    lines = wrap(ctx, title, width);
    size -= 4;
  } while (size > 32 && (lines.length > 3 || lines.some((line) => ctx.measureText(line).width > width)));
  lines = lines.slice(0, 3);
  const height = (size + 4) * 1.08;
  const bottom = COVER_SIZE - (era ? 92 : 48);
  ctx.fillStyle = '#fff';
  lines.forEach((line, i) => ctx.fillText(line, 40, bottom - (lines.length - 1 - i) * height, width));
  if (!era) return;
  ctx.fillStyle = '#1db954';
  ctx.fillRect(40, COVER_SIZE - 62, 36, 5);
  ctx.font = '600 30px system-ui, sans-serif';
  ctx.fillText(era.toUpperCase(), 90, COVER_SIZE - 50, width - 50);
}

export async function renderCover(urls: string[], title: string, era: string) {
  const images = (await Promise.all(urls.map((url) => loadImage(url).catch(() => null)))).filter((i) => i !== null);
  return toJpeg((ctx) => {
    const background = ctx.createLinearGradient(0, 0, COVER_SIZE, COVER_SIZE);
    background.addColorStop(0, '#1db954');
    background.addColorStop(1, '#191541');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, COVER_SIZE, COVER_SIZE);
    const half = COVER_SIZE / 2;
    if (images.length === 4) images.forEach((image, i) => drawCropped(ctx, image, (i % 2) * half, Math.floor(i / 2) * half, half));
    else if (images.length) drawCropped(ctx, images[0], 0, 0, COVER_SIZE);
    drawCaption(ctx, title, era);
  });
}

export async function renderUpload(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    return toJpeg((ctx) => {
      // JPEG has no transparency.
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, COVER_SIZE, COVER_SIZE);
      drawCropped(ctx, image, 0, 0, COVER_SIZE);
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Sends the covers Spotify doesn't have yet. Returns the problem to show, '' after a clean upload,
 * or nothing when there was nothing to send.
 */
export async function uploadCovers(
  lists: SmartPlaylist[],
  provider: Pick<MusicProvider, 'uploadCover'>,
  session: string,
  attempted: Set<string>,
) {
  let result: string | undefined;
  for (const { id, name, targetId } of lists) {
    const cover = readCover(id);
    if (!targetId || !cover || cover.uploadedTo === targetId || !provider.uploadCover) continue;
    const attempt = `${session}:${targetId}:${cover.image.length}:${cover.image.slice(-40)}`;
    if (attempted.has(attempt)) continue;
    attempted.add(attempt);
    try {
      await provider.uploadCover(targetId, base64Of(cover.image));
      const latest = readCover(id);
      if (latest?.image === cover.image) save(key(id), { ...latest, uploadedTo: targetId });
      result ||= '';
    } catch (error) {
      // A missing permission needs a new sign-in; anything else is retried after the next sync.
      if (!(error instanceof SpotifyError) || error.status !== 403) attempted.delete(attempt);
      result = `La playlist «${name}» está guardada, pero no se pudo subir la portada. ${error instanceof Error ? error.message : ''}`;
    }
  }
  return result;
}
