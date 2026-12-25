import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createDemoData, createDemoLibrary, createDemoProvider } from '../lib/demo';
import { LIKED_ID } from '../lib/types';
import { RuleBuilder } from './RuleBuilder';

const render = (sourceId: string) =>
  renderToStaticMarkup(
    <RuleBuilder
      initial={{ ...createDemoData().smartPlaylists[0], sourceId }}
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
