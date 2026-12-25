import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MusicProvider, Track } from '../lib/types';
import { TrackTable } from './TrackTable';

const track: Track = {
  id: 'a', uri: 'spotify:track:a', title: 'A', artists: ['X'], album: 'Y', year: 1990, durationMs: 1000, popularity: null,
};
const render = (patch: Partial<Track>, provider?: MusicProvider) =>
  renderToStaticMarkup(<TrackTable tracks={[{ ...track, ...patch }]} provider={provider} withPopularity={false} />);

describe('TrackTable genre column', () => {
  it('shows two genres, with all of them in the tooltip, and no top tracks column', () => {
    const html = render({ genres: ['metal', 'thrash metal', 'rock'] });
    expect(html).toContain('>Género</th>');
    expect(html).not.toContain('más escuchados');
    expect(html).toContain('<span title="metal, thrash metal, rock">metal, thrash metal</span>');
  });

  it('shows a dash for what is not known and dots while it is being looked up', () => {
    const cells = (html: string) => [...html.matchAll(/<\/span>(—|…)<\/td>/g)].map((m) => m[1]);
    expect(cells(render({ genres: [] }))).toEqual(['—']);
    expect(cells(render({}))).toEqual(['—']);
    const pending = () => new Promise<Track[]>(() => {});
    expect(cells(render({}, { withGenres: pending } as unknown as MusicProvider))).toEqual(['…']);
  });
});

describe('TrackTable play counts', () => {
  it('shows the column, responsive label, and zero when no plays are recorded', () => {
    expect(render({ playCount: 4 })).toContain('>Reproducciones</th>');
    expect(render({ playCount: 4 })).toContain('Reproducciones: </span>4</td>');
    expect(render({})).toContain('Reproducciones: </span>0</td>');
  });

  it('uses the current account counts ahead of previously enriched tracks', () => {
    const html = renderToStaticMarkup(
      <TrackTable tracks={[{ ...track, playCount: 4 }]} playCounts={{ [track.uri]: 5 }} withPopularity={false} />,
    );
    expect(html).toContain('Reproducciones: </span>5</td>');
  });
});
