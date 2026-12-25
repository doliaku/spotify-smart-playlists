import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createDemoData, createDemoLibrary, createDemoProvider } from '../lib/demo';
import { LIKED_ID, type SmartPlaylist } from '../lib/types';
import { RuleBuilder } from './RuleBuilder';

const render = (sourceId: string, patch: Partial<SmartPlaylist> = {}) =>
  renderToStaticMarkup(
    <RuleBuilder
      initial={{ ...createDemoData().smartPlaylists[0], sourceId, ...patch }}
      sources={[{ id: LIKED_ID, name: 'Canciones que te gustan', total: 1 }]}
      provider={createDemoProvider(createDemoLibrary, () => {})}
      paused={false}
      onLoadError={() => {}}
      revision={0}
      withPopularity={false}
      onSave={() => {}}
      onCancel={() => {}}
    />,
  );

describe('RuleBuilder source', () => {
  it('asks for a new source when the saved one disappeared, even with a single option left', () => {
    expect(render('gone')).toMatch(/<option value="gone" disabled="" selected="">Elige una lista/);
    expect(render('gone')).toContain('Elige una lista origen para guardarla.');
  });

  it('shows no placeholder while the source exists', () => {
    expect(render(LIKED_ID)).not.toContain('Elige una lista');
  });
});

describe('RuleBuilder limit', () => {
  it('blocks saving a non-positive limit instead of treating it as unlimited', () => {
    for (const limitUnit of ['tracks', 'minutes', 'hours'] as const) {
      for (const limit of [0, -1]) {
        const html = render(LIKED_ID, { limit, limitUnit });
        expect(html).toContain('El límite debe ser');
        expect(html).toMatch(/<button class="btn-primary" disabled="">/);
      }
    }
  });

  it('allows an empty or positive limit', () => {
    expect(render(LIKED_ID, { limit: null })).not.toContain('El límite debe ser');
    expect(render(LIKED_ID, { limit: 1.5, limitUnit: 'hours' })).not.toContain('El límite debe ser');
  });
});

describe('RuleBuilder top tracks', () => {
  it('offers the three periods instead of free text', () => {
    const html = render(LIKED_ID, { rules: [{ id: 'r', field: 'topTracks', op: 'is', value: 'medium_term' }] });
    expect(html).toContain('<option value="medium_term" selected="">Últimos 6 meses</option>');
    expect(html).toContain('Últimas 4 semanas');
    expect(html).toContain('De siempre');
  });
});
