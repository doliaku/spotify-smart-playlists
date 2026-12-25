import { afterEach, describe, expect, it, vi } from 'vitest';
import { logout, startLogin } from './auth';
import { cooldownStore } from './pacing';
import { createSpotifyProvider } from './spotify';
import { syncAll } from './sync';
import { LIKED_ID, type PlaylistInfo, type SmartPlaylist } from './types';

const item = { item: { type: 'track', id: 't', uri: 'spotify:track:t', name: 'T', artists: [{ id: 'a', name: 'A' }], album: { release_date: '1991' }, duration_ms: 1 } };

/** Spotify answering everything except the playlist list. */
function limitedLibrary(known: PlaylistInfo[] = []) {
  const calls: string[] = [];
  const fetcher = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    calls.push(`${init?.method} ${pathname}`);
    if (pathname === '/v1/me/playlists') return new Response('', { status: 429 });
    return new Response(JSON.stringify({ items: [item], total: 1, next: null }));
  });
  const provider = createSpotifyProvider(async () => 'token', fetcher, undefined, undefined, undefined, {
    remembered: { get: () => known, set() {} },
  });
  return { calls, provider };
}

describe('a limit on the playlist list only', () => {
  it('leaves Liked Songs and the last known playlists, and reads each list once', async () => {
    const { calls, provider } = limitedLibrary([{ id: 'old', name: 'Old', total: 1 }]);
    expect((await provider.listPlaylists()).map((p) => p.id)).toEqual([LIKED_ID, 'old']);
    expect(provider.playlistLimit!()).toMatchObject({ code: 'rate_limited' });
    expect(await provider.getTracks(LIKED_ID)).toHaveLength(1);
    await provider.getTracks('target');
    await provider.getTracks('target');
    await provider.listPlaylists();
    expect(calls.filter((c) => c.endsWith('/playlists/target/items'))).toHaveLength(1);
    expect(calls.filter((c) => c.endsWith('/me/playlists'))).toHaveLength(1);
  });

  it('still syncs a saved smart playlist, without creating another one', async () => {
    const { calls, provider } = limitedLibrary();
    const list: SmartPlaylist = { id: 's', name: 'S', sourceId: LIKED_ID, targetId: 'target', match: 'all', sort: 'source', limit: null, rules: [{ id: 'r', field: 'year', op: 'after', value: '1980' }] };
    const patch = vi.fn();
    await syncAll(provider, [list], { patch, log() {} });
    expect(patch).toHaveBeenLastCalledWith('s', expect.objectContaining({ trackCount: 1, error: undefined }));
    expect(calls.some((c) => c.startsWith('POST'))).toBe(false);
  });
});

describe('reading a playlist just written during the limit', () => {
  it('does not show what was kept from before', async () => {
    const { calls, provider } = limitedLibrary();
    await provider.listPlaylists();
    await provider.getTracks('target');
    await provider.writePlaylist('target', { strategy: 'replace', added: [], removed: [] }, []);
    calls.length = 0;
    await provider.getTracks('target');
    expect(calls).toEqual(['GET /v1/playlists/target/items']);
  });
});

describe('forgetting limits', () => {
  afterEach(() => vi.unstubAllGlobals());

  function browser() {
    const entries = new Map<string, string>([['ssp.tokens', JSON.stringify({ clientId: 'old' })]]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => void entries.set(key, value),
      removeItem: (key: string) => void entries.delete(key),
    });
    vi.stubGlobal('sessionStorage', { setItem() {} });
    vi.stubGlobal('window', { location: { origin: 'https://x.test', pathname: '/', assign() {} } });
    const limit = () => cooldownStore.set('/me', { until: Date.now() + 60_000, told: true, strikes: 0, path: '/me' });
    return { entries, limit };
  }

  it('does not apply one app\'s limit to another Client ID', () => {
    const { entries, limit } = browser();
    limit();
    expect(cooldownStore.current()).toBeDefined();
    entries.set('ssp.tokens', JSON.stringify({ clientId: 'new' }));
    expect(cooldownStore.current()).toBeUndefined();
  });

  it('clears them when disconnecting or starting a new sign-in', async () => {
    vi.stubEnv('VITE_STATIC_MODE', 'true');
    const { entries, limit } = browser();
    limit();
    await logout();
    expect(entries.has('ssp.cooldown')).toBe(false);
    limit();
    await startLogin('a'.repeat(32));
    expect(entries.has('ssp.cooldown')).toBe(false);
    vi.unstubAllEnvs();
  });
});
