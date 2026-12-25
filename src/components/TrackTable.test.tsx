import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MusicProvider, Track } from '../lib/types';
import { TrackTable } from './TrackTable';

const track: Track = {
  id: 'a', uri: 'spotify:track:a', title: 'A', artists: ['X'], album: 'Y', year: 1990, durationMs: 1000, popularity: null,
};
const render = (patch: Partial<Track>, provider?: MusicProvider) =>
  renderToStaticMarkup(<TrackTable tracks={[{ ...track, ...patch }]} provider={provider} withPopularity={false} />);

describe('TrackTable genre and top tracks columns', () => {
  it('shows two genres and the best rank, with everything in the tooltips', () => {
    const html = render({ genres: ['metal', 'thrash metal', 'rock'], topRanks: { short_term: 12, long_term: 3 } });
    expect(html).toContain('>Género</th>');
    expect(html).toContain('>Puesto en Tus más escuchados</th>');
    expect(html).toContain('<span title="metal, thrash metal, rock">metal, thrash metal</span>');
    expect(html).toContain('<span title="Últimas 4 semanas: #12 · De siempre: #3">#3 (siempre)</span>');
  });

  it('shows a dash for what is not known and dots while it is being looked up', () => {
    const cells = (html: string) => [...html.matchAll(/<\/span>(—|…)<\/td>/g)].map((m) => m[1]);
    expect(cells(render({ genres: [], topRanks: {} }))).toEqual(['—', '—']);
    expect(cells(render({}))).toEqual(['—', '—']);
    const pending = () => new Promise<Track[]>(() => {});
    expect(cells(render({}, { withGenres: pending, withTopRanks: pending } as unknown as MusicProvider))).toEqual(['…', '…']);
  });
});
