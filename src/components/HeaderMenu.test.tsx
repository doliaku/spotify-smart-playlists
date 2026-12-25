import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { getStaticSmartPlaylists, preferredClientId } from '../lib/auth';
import { rateLimited } from '../lib/errors';
import { MenuItems } from './HeaderMenu';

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

const account = { disconnecting: false, onViewDemo() {}, onDisconnect() {} };
const menu = (connected = false) => renderToStaticMarkup(
  <MenuItems session="s" busy={false} account={connected ? account : undefined} notice="" setNotice={() => {}} />,
);

describe('header menu', () => {
  it.each(['spotify', 'demo'])('is a closed hamburger with a stored token before Spotify answers, in %s mode', (mode) => {
    browser({ 'ssp.tokens': tokens, 'ssp.mode': mode });
    const html = renderToStaticMarkup(<App loginError={rateLimited(30)} />);
    expect(html).toContain('aria-label="Menú" aria-expanded="false"');
    expect(html).not.toContain('Copiar token de renovación');
    expect(menu()).toContain('Copiar Client ID');
    expect(menu()).toContain('Copiar token de renovación');
    expect(menu()).toContain('Exportar reglas');
  });

  it('holds «Ver demo» and «Desconectar» instead of the top bar, in server mode too', () => {
    browser({ 'ssp.tokens': { userId: 'u', sessionKey: 'k' }, 'ssp.mode': 'spotify' });
    vi.stubEnv('VITE_STATIC_MODE', 'false');
    const html = renderToStaticMarkup(<App loginError={null} />);
    expect(html).toContain('aria-label="Menú"');
    expect(html).not.toContain('Ver demo');
    expect(html).not.toContain('Desconectar');
    expect(menu(true)).toContain('Ver demo');
    expect(menu(true)).toContain('Desconectar');
    expect(menu(true)).not.toContain('Client ID');
  });

  it('keeps only the Client ID after disconnecting', () => {
    browser({ 'ssp.clientId': tokens.clientId });
    expect(renderToStaticMarkup(<App loginError={null} />)).toContain('aria-label="Menú"');
    expect(menu()).toContain('Copiar Client ID');
    expect(menu()).not.toContain('Copiar token de renovación');
  });

  it('is absent with nothing stored, even when the build has a Client ID', () => {
    browser({});
    vi.stubEnv('VITE_SPOTIFY_CLIENT_ID', tokens.clientId);
    expect(renderToStaticMarkup(<App loginError={null} />)).not.toContain('aria-label="Menú"');
  });
});

describe('the Client ID to sign in with', () => {
  const built = 'b'.repeat(32);
  const typed = 'c'.repeat(32);

  it('is the last one typed, else the one in the build', () => {
    browser({});
    expect(preferredClientId()).toBe('');
    vi.stubEnv('VITE_SPOTIFY_CLIENT_ID', built);
    expect(preferredClientId()).toBe(built);
    expect(renderToStaticMarkup(<App loginError={null} />)).toContain('Usar otro Client ID');
    localStorage.setItem('ssp.clientId', JSON.stringify(typed));
    expect(preferredClientId()).toBe(typed);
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
