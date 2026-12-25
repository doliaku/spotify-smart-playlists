import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createDemoData, createDemoLibrary, createDemoProvider } from '../lib/demo';
import { describeCriteria } from '../lib/labels';
import { LIKED_ID } from '../lib/types';
import { AddTrackModal } from './AddTrackModal';
import { RuleBuilder } from './RuleBuilder';
import { Sidebar } from './Sidebar';

const noop = () => {};

it('gives a new playlist a neutral preview and explains what is required to save', () => {
  const library = createDemoLibrary();
  const html = renderToStaticMarkup(
    <RuleBuilder
      sources={[{ id: LIKED_ID, name: 'Canciones que te gustan', total: 18 }]}
      provider={createDemoProvider(() => library, noop)}
      revision={0}
      withPopularity
      onSave={noop}
      onCancel={noop}
    />,
  );

  expect(html).toContain('Si cumple');
  expect(html).toContain('todas las reglas</option>');
  expect(html).toContain('al menos una regla</option>');
  expect(html).toContain('Escribe un valor en las reglas para ver los temas que coinciden.');
  expect(html).toContain('Para guardar la playlist, escribe un nombre y completa todas las reglas.');
  expect(html).not.toContain('Sin temas.');
});

it('leaves the sidebar unhighlighted with no selection and keeps rule summaries concise', () => {
  const { smartPlaylists } = createDemoData();
  const html = renderToStaticMarkup(
    <Sidebar sources={[]} smart={smartPlaylists} selection={null} canCreate onSelect={noop} onNew={noop} />,
  );

  expect(html).toContain('Soda Stereo de los 80');
  expect(html).not.toContain('bg-accent/20');
  expect(describeCriteria(smartPlaylists[0])).toBe(
    'Artista es Soda Stereo y Año está entre 1980 y 1989 · Orden: Año (más antiguos primero)',
  );
});

describe('demo add-track default', () => {
  const library = createDemoLibrary();
  const { smartPlaylists } = createDemoData();
  const suggest = (initialPlaylistId?: string, preferredSmartId?: string) =>
    renderToStaticMarkup(
      <AddTrackModal
        library={library}
        smart={smartPlaylists}
        initialPlaylistId={initialPlaylistId}
        preferredSmartId={preferredSmartId}
        onAdd={noop}
        onClose={noop}
      />,
    );

  it('suggests an available match, preferring the smart playlist being viewed', () => {
    expect(suggest(LIKED_ID)).toContain('Entrará en: Soda Stereo de los 80');
    const preferred = { ...smartPlaylists[1], sourceId: LIKED_ID };
    const html = renderToStaticMarkup(
      <AddTrackModal
        library={library}
        smart={[...smartPlaylists.slice(0, 1), preferred]}
        initialPlaylistId={LIKED_ID}
        preferredSmartId={preferred.id}
        onAdd={noop}
        onClose={noop}
      />,
    );
    expect(html).toContain('Entrará en: Radiohead noventoso');
  });

  it('falls back when the source has no qualifying tracks and when the source is unknown', () => {
    expect(suggest('demo-ruta')).toContain('No entrará en ninguna playlist inteligente de esta lista.');
    expect(suggest('missing')).toContain('Entrará en: Soda Stereo de los 80');
  });

  it('skips a raw match outside the cap when suggesting a track for the preferred list', () => {
    const [list] = smartPlaylists;
    const outside = library.catalog.find((t) => t.title === 'Trátame suavemente')!;
    const inside = library.catalog.find((t) => t.title === 'Cuando pase el temblor')!;
    const html = renderToStaticMarkup(
      <AddTrackModal
        library={{ ...library, catalog: [outside, ...library.catalog.filter((t) => t.id !== outside.id)] }}
        smart={[{ ...list, rules: list.rules.slice(0, 1), sort: 'title', limit: 1 }]}
        preferredSmartId={list.id}
        onAdd={noop}
        onClose={noop}
      />,
    );
    expect(html).toContain(`<option value="${inside.id}" selected="">`);
    expect(html).toContain(`Entrará en: ${list.name}`);
  });

  it('defaults to manual entry when there are no available catalog tracks', () => {
    const html = renderToStaticMarkup(
      <AddTrackModal library={{ ...library, catalog: [] }} smart={smartPlaylists} onAdd={noop} onClose={noop} />,
    );
    expect(html).toContain('Completa título, artista, año y duración.');
  });
});
