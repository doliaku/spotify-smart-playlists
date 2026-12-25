import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import App, { finishSpotifySave, OpenInSpotify } from './App';

it.each([
  [false, 'CONECTANDO…'],
  [true, 'MODO DEMO'],
])('restores the saved Spotify mode only for a usable session (rejected: %s)', (rejected, status) => {
  const stored = new Map([
    ['ssp.mode', JSON.stringify('spotify')],
    ['ssp.tokens', JSON.stringify({ userId: 'test-user', sessionKey: 'test-session', rejected })],
  ]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null });
  try {
    expect(renderToStaticMarkup(<App loginError={null} />)).toContain(status);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('saving a Spotify rule draft', () => {
  it('finishes only after the sync succeeds', async () => {
    let complete!: (result: boolean) => void;
    const finish = vi.fn();
    const saving = finishSpotifySave(
      () => new Promise((resolve) => { complete = resolve; }),
      () => true,
      finish,
    );
    expect(finish).not.toHaveBeenCalled();
    complete(true);
    await saving;
    expect(finish).toHaveBeenCalledOnce();
  });

  it.each([false, undefined])('leaves the editor open when sync fails or is skipped (%s)', async (result) => {
    const finish = vi.fn();
    await finishSpotifySave(() => result === undefined ? undefined : Promise.resolve(result), () => true, finish);
    expect(finish).not.toHaveBeenCalled();
  });

  it('does not close a different editor after a successful save', async () => {
    const finish = vi.fn();
    await finishSpotifySave(async () => true, () => false, finish);
    expect(finish).not.toHaveBeenCalled();
  });
});

it('links a smart playlist to Spotify in a new tab', () => {
  expect(renderToStaticMarkup(<OpenInSpotify targetId="abc123" />)).toBe(
    '<a class="btn" href="https://open.spotify.com/playlist/abc123" target="_blank" rel="noopener noreferrer">Abrir en Spotify</a>',
  );
});
