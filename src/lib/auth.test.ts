import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearTokens, completeLogin, connectSpotify, getAccessToken, getSession, getSpotifyState, getStaticRefreshToken, getTokens,
  hasSession, isValidClientId, logout, redirectUri, startLogin, syncSpotifyLists, updateSpotifyLists,
} from './auth';
import type { SmartPlaylist } from './types';

const clientId = '0123456789abcdef0123456789abcdef';
const pending = { clientId, state: 'expected', verifier: 'test-verifier' };
const tokenKey = 'ssp.tokens';
const pendingKey = 'ssp.pkce';
const fetcher = vi.fn<typeof fetch>();

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

beforeEach(() => {
  vi.stubGlobal('sessionStorage', storage());
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:3000', assign: vi.fn() } });
  vi.stubGlobal('fetch', fetcher.mockReset());
});

afterEach(() => vi.unstubAllGlobals());

describe('Client ID', () => {
  it.each([
    [clientId, true],
    [`  ${clientId.toUpperCase()} \n`, true],
    [clientId.slice(1), false],
    [`g${clientId.slice(1)}`, false],
    ['   ', false],
  ])('validates %j', (value, valid) => expect(isValidClientId(value)).toBe(valid));

  it('rejects a malformed Client ID without redirecting or saving pending state', async () => {
    await expect(startLogin('bad ID')).rejects.toMatchObject({ code: 'invalid_client' });
    expect(window.location.assign).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
  });
});

describe('GitHub Pages mode', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_STATIC_MODE', 'true');
    vi.stubEnv('BASE_URL', '/spotify-smart-playlists/');
    vi.stubGlobal('window', { location: { origin: 'https://doliaku.github.io', assign: vi.fn() } });
  });
  afterEach(() => vi.unstubAllEnvs());

  const signInHere = (expiresAt = Date.now() + 3_600_000) =>
    localStorage.setItem(tokenKey, JSON.stringify({
      clientId, session: 'browser-session', accessToken: 'access', refreshToken: 'refresh', expiresAt,
    }));

  it('exchanges PKCE under the project base and stores tokens without contacting the app server', async () => {
    await startLogin(clientId);
    const authorization = new URL(vi.mocked(window.location.assign).mock.calls[0][0] as string);
    const uri = 'https://doliaku.github.io/spotify-smart-playlists/callback';
    expect(redirectUri()).toBe(uri);
    expect(authorization.searchParams.get('redirect_uri')).toBe(uri);
    expect(authorization.searchParams.get('scope')?.split(' ')).toContain('user-read-recently-played');
    expect(authorization.searchParams.get('scope')?.split(' ')).toContain('ugc-image-upload');
    fetcher.mockResolvedValueOnce(Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }));
    await completeLogin(`?code=code&state=${authorization.searchParams.get('state')}`);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://accounts.spotify.com/api/token', expect.anything());
    expect((fetcher.mock.calls[0][1]?.body as URLSearchParams).get('redirect_uri')).toBe(uri);
    expect(getStaticRefreshToken(getSession())).toBe('refresh');
    await logout();
    expect(getStaticRefreshToken(getSession())).toBeNull();
    expect(localStorage.getItem(tokenKey)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('uses a valid token and renews expired or forcibly refreshed tokens without losing the session', async () => {
    signInHere();
    await expect(getAccessToken()).resolves.toBe('access');
    expect(fetcher).not.toHaveBeenCalled();
    signInHere(0);
    fetcher
      .mockResolvedValueOnce(Response.json({ access_token: 'renewed', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ access_token: 'forced', refresh_token: 'rotated', expires_in: 3600 }));
    await expect(getAccessToken()).resolves.toBe('renewed');
    expect(getStaticRefreshToken('browser-session')).toBe('refresh');
    await expect(getAccessToken(true)).resolves.toBe('forced');
    expect(getStaticRefreshToken('browser-session')).toBe('rotated');
    expect(Object.fromEntries(fetcher.mock.calls[0][1]?.body as URLSearchParams)).toEqual({
      grant_type: 'refresh_token', client_id: clientId, refresh_token: 'refresh',
    });
  });

  it('clears a revoked local token and fails without credentials', async () => {
    signInHere(0);
    fetcher.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }));
    await expect(getAccessToken()).rejects.toMatchObject({ code: 'auth_expired' });
    await expect(getAccessToken()).rejects.toMatchObject({ code: 'auth_expired' });
    expect(getTokens()).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('stores and synchronizes definitions per Spotify account, persisting the target and log', async () => {
    signInHere();
    const session = getSession();
    expect(await connectSpotify(session)).toBe(session);
    const play = {
      played_at: '2026-01-01T00:00:00.000Z',
      track: { type: 'track', id: 't', uri: 'spotify:track:t' },
    };
    const nextPlay = { ...play, played_at: '2026-01-01T00:04:00.000Z' };
    fetcher
      .mockResolvedValueOnce(Response.json({ id: 'local-account' }))
      .mockResolvedValueOnce(Response.json({ items: [play] }))
      .mockResolvedValueOnce(Response.json({ items: [nextPlay, play] }))
      .mockResolvedValueOnce(Response.json({ total: 0 }))
      .mockResolvedValueOnce(Response.json({ items: [], next: null }))
      .mockResolvedValueOnce(Response.json({ total: 0, items: [], next: null }))
      .mockResolvedValueOnce(Response.json({ id: 'target', name: 'New' }));
    const list: SmartPlaylist = {
      id: 'list', name: 'New', sourceId: 'liked', match: 'all', limit: null, sort: 'source',
      rules: [{ id: 'rule', op: 'contains', field: 'title', value: 'live' }],
    };
    await expect(syncSpotifyLists(session, false)).resolves.toMatchObject({
      smartPlaylists: [], lastRun: null, playCounts: { 'spotify:track:t': 1 },
    });
    await updateSpotifyLists(session, [list]);
    await expect(syncSpotifyLists(session, true)).resolves.toMatchObject({
      smartPlaylists: [{ targetId: 'target', trackCount: 0 }], log: [{ kind: 'created' }], lastRun: expect.any(String),
      playCounts: { 'spotify:track:t': 2 },
    });
    expect(JSON.parse(localStorage.getItem('ssp.data.spotify.local-account')!)).toMatchObject({
      smartPlaylists: [{ targetId: 'target' }],
      playHistory: {
        counts: { 'spotify:track:t': 2 },
        seen: [`${nextPlay.played_at}|spotify:track:t`, `${play.played_at}|spotify:track:t`],
      },
    });
    await expect(getSpotifyState(session)).resolves.toMatchObject({ user: { id: 'local-account' }, canImport: false });
    await expect(updateSpotifyLists(session, [{ ...list, targetId: null }])).resolves.toMatchObject({
      smartPlaylists: [{ targetId: undefined }],
    });
    expect(fetcher.mock.calls.every(([url]) => String(url).startsWith('https://api.spotify.com/'))).toBe(true);
  });

  it.each([403, 429])('saves and syncs unrelated browser playlists when recent plays answer %i', async (status) => {
    signInHere();
    localStorage.setItem(tokenKey, JSON.stringify({ ...getTokens(), session: `old-scope-session-${status}` }));
    const session = getSession();
    fetcher
      .mockResolvedValueOnce(Response.json({ id: 'old-scope-account' }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Insufficient client scope' } }, { status }))
      .mockResolvedValueOnce(Response.json({ total: 0 }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(Response.json({ total: 0, items: [] }))
      .mockResolvedValueOnce(Response.json({ id: 'target', name: 'New' }));
    await updateSpotifyLists(session, [{
      id: 'list', name: 'New', sourceId: 'liked', match: 'all', limit: null, sort: 'source',
      rules: [{ id: 'rule', op: 'contains', field: 'title', value: 'live' }],
    }]);
    const result = await syncSpotifyLists(session, false);
    expect(result).toMatchObject({
      lastError: null,
      playCountsError: expect.stringContaining(status === 403 ? 'user-read-recently-played' : 'Spotify'),
      smartPlaylists: [{ targetId: 'target' }],
    });
    expect(result.smartPlaylists[0].error).toBeUndefined();
  });
});

describe('completeLogin', () => {
  it.each([
    ['access_denied', 'Cancelaste el inicio de sesión en Spotify. Podés volver a intentarlo cuando quieras.'],
    ['server_error', 'Spotify no pudo completar la conexión (server_error). Podés volver a intentarlo.'],
  ])('reports OAuth error %s and consumes the attempt', async (reason, message) => {
    sessionStorage.setItem(pendingKey, JSON.stringify(pending));
    await expect(completeLogin(`?error=${reason}`)).rejects.toMatchObject({ code: 'auth_cancelled', message });
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [null, '?code=code&state=expected'],
    [{ ...pending, verifier: '' }, '?code=code&state=expected'],
    [{ ...pending, state: '' }, '?code=code'],
    [pending, '?code=code&state=wrong'],
    [pending, '?state=expected'],
  ])('rejects incomplete or mismatched callbacks (%j, %s)', async (request, query) => {
    if (request) sessionStorage.setItem(pendingKey, JSON.stringify(request));
    await expect(completeLogin(query)).rejects.toMatchObject({ code: 'auth_state_mismatch' });
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reports an unrecognized Client ID from the token endpoint', async () => {
    sessionStorage.setItem(pendingKey, JSON.stringify(pending));
    fetcher.mockResolvedValue(Response.json({ error: 'invalid_client' }, { status: 400 }));
    await expect(completeLogin('?code=code&state=expected')).rejects.toMatchObject({ code: 'invalid_client', status: 400 });
    expect(getTokens()).toBeNull();
  });

  it('tells the user to start a new login after a throttled callback', async () => {
    sessionStorage.setItem(pendingKey, JSON.stringify(pending));
    fetcher.mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '15' } }));
    await expect(completeLogin('?code=code&state=expected')).rejects.toMatchObject({
      code: 'rate_limited', retryAfterSec: 15, message: expect.stringContaining('volvé a conectar'),
    });
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
  });

  it('exchanges a valid callback and saves the session', async () => {
    sessionStorage.setItem(pendingKey, JSON.stringify(pending));
    fetcher.mockResolvedValueOnce(Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ user: { id: 'a' }, sessionKey: 'a' }));
    await completeLogin('?code=code&state=expected');
    expect(Object.fromEntries(fetcher.mock.calls[0][1]?.body as URLSearchParams)).toMatchObject({
      grant_type: 'authorization_code', code: 'code', code_verifier: pending.verifier,
    });
    expect(fetcher.mock.calls[1][0]).toBe('/api/auth/session');
    expect(getTokens()).toEqual({ userId: 'a', sessionKey: 'a' });
  });
});

describe('getAccessToken', () => {
  beforeEach(() => {
    signIn('refresh-session');
  });

  it('gets an access token from the server and reuses it while it is valid', async () => {
    fetcher.mockResolvedValue(Response.json({ accessToken: 'new', expiresAt: Date.now() + 3_600_000 }));
    await expect(getAccessToken()).resolves.toBe('new');
    expect(fetcher.mock.calls[0][0]).toBe('/api/auth/token');
    expect(getTokens()).toEqual({ userId: 'refresh-session', sessionKey: 'refresh-session' });
    await expect(getAccessToken()).resolves.toBe('new');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('clears the session when the server reports a rejected refresh', async () => {
    fetcher.mockResolvedValue(Response.json({ error: 'invalid_grant' }, { status: 401 }));
    await expect(getAccessToken(true)).rejects.toMatchObject({ code: 'auth_expired', status: 401 });
    expect(getTokens()).toBeNull();
  });

  it('clears the session and preserves invalid_client when a refresh returns HTTP 400', async () => {
    fetcher.mockResolvedValue(Response.json({ code: 'invalid_client' }, { status: 400 }));
    await expect(getAccessToken(true)).rejects.toMatchObject({ code: 'invalid_client', status: 400 });
    expect(getTokens()).toBeNull();
  });

  it('keeps the session when the server returns a rate limit', async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '20' } }));
    await expect(getAccessToken(true)).rejects.toMatchObject({ code: 'rate_limited', retryAfterSec: 20 });
    expect(getTokens()).toEqual({ userId: 'refresh-session', sessionKey: 'refresh-session' });
  });
});

const signIn = (name: string) =>
  localStorage.setItem(
    'ssp.tokens',
    JSON.stringify({ userId: name, sessionKey: name }),
  );

describe('logout', () => {
  it('disconnects a server session even after browser credentials were rejected', async () => {
    signIn('rejected');
    expect(hasSession()).toBe(true);
    clearTokens();
    expect(hasSession()).toBe(false);
    expect(getTokens()).toBeNull();
    expect(getSession()).toBe('');
    await expect(getAccessToken()).rejects.toMatchObject({ code: 'auth_expired' });
    expect(fetcher).not.toHaveBeenCalled();

    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await logout();
    expect(fetcher).toHaveBeenCalledWith('/api/auth/session', expect.objectContaining({
      method: 'DELETE', headers: { Authorization: 'Bearer rejected' },
    }));
    expect(localStorage.getItem(tokenKey)).toBeNull();
  });

  it('allows retrying a failed disconnect without removing a replacement session', async () => {
    signIn('rejected');
    clearTokens();
    fetcher.mockRejectedValueOnce(new Error('offline'));
    await expect(logout()).rejects.toMatchObject({ code: 'network' });

    fetcher.mockImplementationOnce(async () => {
      signIn('replacement');
      return new Response(null, { status: 204 });
    });
    await logout();
    expect(fetcher).toHaveBeenLastCalledWith('/api/auth/session', expect.objectContaining({
      method: 'DELETE', headers: { Authorization: 'Bearer rejected' },
    }));
    expect(getSession()).toBe('replacement');
  });

  it('does not send a disconnect when no server session exists', async () => {
    expect(hasSession()).toBe(false);
    await logout();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

async function pendingRefresh() {
  let answer!: (response: Response) => void;
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (url === '/api/auth/session' && init.method === 'DELETE') return Promise.resolve(new Response(null, { status: 204 }));
    expect(url).toBe('/api/auth/token?force=1');
    return new Promise<Response>((resolve) => (answer = resolve));
  });
  const token = getAccessToken(true);
  await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
  return {
    token,
    succeed: () => answer(Response.json({ accessToken: 'new', expiresAt: Date.now() + 3_600_000 })),
    reject: () => answer(Response.json({ error: 'invalid_grant' }, { status: 401 })),
  };
}

describe('token refresh', () => {
  beforeEach(() => signIn('a'));
  it('gets the refreshed token without storing Spotify credentials in the browser', async () => {
    const refresh = await pendingRefresh();
    refresh.succeed();
    expect(await refresh.token).toBe('new');
    expect(getTokens()).toEqual({ userId: 'a', sessionKey: 'a' });
  });

  it('does not undo a disconnect made while in flight', async () => {
    const refresh = await pendingRefresh();
    await logout();
    refresh.succeed();
    await expect(refresh.token).rejects.toMatchObject({ code: 'auth_expired' });
    expect(getTokens()).toBeNull();
  });

  it('does not log out a newer session when the old refresh token is rejected', async () => {
    const refresh = await pendingRefresh();
    signIn('b');
    refresh.reject();
    await expect(refresh.token).rejects.toThrow();
    expect(getTokens()).toEqual({ userId: 'b', sessionKey: 'b' });
  });

  it('refuses to hand a session the token of another account', async () => {
    signIn('s2');
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      expect(url).toBe('/api/auth/token');
      expect(init.headers).toEqual({ Authorization: 'Bearer s2' });
      return Promise.resolve(Response.json({ accessToken: 'other', expiresAt: Date.now() + 3_600_000 }));
    });
    await expect(getAccessToken(false, 's1')).rejects.toThrow('cambió');
    expect(await getAccessToken(false, 's2')).toBe('other');
  });

  it('registers a legacy browser login once before requesting a server token', async () => {
    const legacy = { clientId: 'c', accessToken: 'legacy', refreshToken: 'legacy-refresh', expiresAt: 0 };
    localStorage.setItem(tokenKey, JSON.stringify(legacy));
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/auth/session') {
        expect(JSON.parse(String(init.body))).toEqual(legacy);
        return Response.json({ user: { id: 'migrated' }, sessionKey: 'migrated-key' });
      }
      expect(url).toBe('/api/auth/token');
      expect(init.headers).toEqual({ Authorization: 'Bearer migrated-key' });
      return Response.json({ accessToken: 'migrated-access', expiresAt: Date.now() + 3_600_000 });
    });
    vi.stubGlobal('fetch', fetcher);
    expect(await Promise.all([getAccessToken(), getAccessToken()])).toEqual(['migrated-access', 'migrated-access']);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/auth/session', '/api/auth/token']);
    expect(getTokens()).toEqual({ userId: 'migrated', sessionKey: 'migrated-key' });
  });

  it('leaves a replacement login intact when the old migration uses the same refresh token', async () => {
    const legacy = { clientId, accessToken: 'legacy', refreshToken: 'same', expiresAt: 0 };
    localStorage.setItem(tokenKey, JSON.stringify({ ...legacy, session: 'original' }));
    let answer!: (response: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const token = getAccessToken();
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    localStorage.setItem(tokenKey, JSON.stringify({ ...legacy, session: 'replacement' }));
    answer(Response.json({ error: 'invalid_grant' }, { status: 401 }));
    await expect(token).rejects.toMatchObject({ code: 'auth_expired' });
    expect(getTokens()).toMatchObject({ session: 'replacement' });
  });
});
