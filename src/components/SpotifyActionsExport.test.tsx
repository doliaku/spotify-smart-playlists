import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { getStaticSmartPlaylists } from '../lib/auth';
import { rateLimited } from '../lib/errors';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function browser(entries: Record<string, unknown>) {
  const storage: Record<string, unknown> = {};
  const methods = {
    getItem: (key: string) => (key in storage ? String(storage[key]) : null),
    setItem: (key: string, value: string) => void (storage[key] = value),
    removeItem: (key: string) => void delete storage[key],
  };
  for (const [name, value] of Object.entries(methods)) Object.defineProperty(storage, name, { value });
  for (const [key, value] of Object.entries(entries)) storage[key] = JSON.stringify(value);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { location: { origin: 'https://x.test', pathname: '/' } });
  vi.stubEnv('VITE_STATIC_MODE', 'true');
}

const tokens = { clientId: 'a'.repeat(32), accessToken: 'a', refreshToken: 'r', expiresAt: 0, session: 's' };

describe('GitHub Actions controls', () => {
  it.each(['spotify', 'demo'])('are on screen with a stored token before Spotify answers, in %s mode', (mode) => {
    browser({ 'ssp.tokens': tokens, 'ssp.mode': mode });
    const html = renderToStaticMarkup(<App loginError={rateLimited(30)} />);
    expect(html).toContain('Copiar token de renovación');
    expect(html).toContain('Exportar reglas');
    expect(html).not.toContain('<details');
  });

  it('are absent without a stored token', () => {
    browser({});
    expect(renderToStaticMarkup(<App loginError={null} />)).not.toContain('Copiar token de renovación');
  });
});

describe('rules to export without asking Spotify', () => {
  const data = (name: string) => ({ smartPlaylists: [{ name }], log: [] });

  it('are those of the account last seen for this session', () => {
    browser({ 'ssp.account': { session: 's', id: 'me' }, 'ssp.data.spotify.me': data('mine'), 'ssp.data.spotify.other': data('theirs') });
    expect(getStaticSmartPlaylists('s')).toEqual([{ name: 'mine' }]);
  });

  it('are those of the only account kept here, and unknown with several', () => {
    browser({ 'ssp.data.spotify.me': data('mine') });
    expect(getStaticSmartPlaylists('s')).toEqual([{ name: 'mine' }]);
    localStorage.setItem('ssp.data.spotify.other', JSON.stringify(data('theirs')));
    expect(getStaticSmartPlaylists('s')).toBeNull();
  });
});
