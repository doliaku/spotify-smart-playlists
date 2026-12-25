import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearTokens, completeLogin, getAccessToken, getTokens, isValidClientId, startLogin } from './auth';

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
    fetcher.mockResolvedValue(Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }));
    await completeLogin('?code=code&state=expected');
    expect(Object.fromEntries(fetcher.mock.calls[0][1]?.body as URLSearchParams)).toMatchObject({
      grant_type: 'authorization_code', code: 'code', code_verifier: pending.verifier,
    });
    expect(getTokens()).toMatchObject({ clientId, accessToken: 'access', refreshToken: 'refresh' });
  });
});

describe('getAccessToken', () => {
  beforeEach(() => {
    localStorage.setItem(tokenKey, JSON.stringify({ clientId, accessToken: 'old', refreshToken: 'refresh', expiresAt: 0 }));
  });

  it('refreshes an expired token and preserves the refresh token when Spotify does not rotate it', async () => {
    fetcher.mockResolvedValue(Response.json({ access_token: 'new', expires_in: 3600 }));
    await expect(getAccessToken()).resolves.toBe('new');
    expect(Object.fromEntries(fetcher.mock.calls[0][1]?.body as URLSearchParams)).toMatchObject({
      grant_type: 'refresh_token', refresh_token: 'refresh',
    });
    expect(getTokens()).toMatchObject({ accessToken: 'new', refreshToken: 'refresh' });
    await expect(getAccessToken()).resolves.toBe('new');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    [403, { error: 'invalid_grant' }],
    [400, {}],
    [401, {}],
  ])('clears the session when refresh is rejected (%s, %j)', async (status, body) => {
    fetcher.mockResolvedValue(Response.json(body, { status }));
    await expect(getAccessToken()).rejects.toMatchObject({ code: 'auth_expired', status });
    expect(getTokens()).toBeNull();
  });

  it('clears the session and preserves invalid_client when a refresh returns HTTP 400', async () => {
    fetcher.mockResolvedValue(Response.json({ error: 'invalid_client' }, { status: 400 }));
    await expect(getAccessToken()).rejects.toMatchObject({ code: 'invalid_client', status: 400 });
    expect(getTokens()).toBeNull();
  });
});

const signIn = (name: string) =>
  localStorage.setItem(
    'ssp.tokens',
    JSON.stringify({ clientId: 'c', accessToken: `access-${name}`, refreshToken: `refresh-${name}`, expiresAt: 0 }),
  );

function pendingRefresh() {
  let answer!: (response: Response) => void;
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (answer = resolve)));
  const token = getAccessToken();
  return {
    token,
    succeed: () => answer(new Response(JSON.stringify({ access_token: 'new', expires_in: 3600 }))),
    reject: () => answer(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })),
  };
}

describe('token refresh', () => {
  beforeEach(() => signIn('a'));

  it('stores the refreshed token', async () => {
    const refresh = pendingRefresh();
    refresh.succeed();
    expect(await refresh.token).toBe('new');
    expect(getTokens()?.refreshToken).toBe('refresh-a');
  });

  it('does not undo a disconnect made while in flight', async () => {
    const refresh = pendingRefresh();
    clearTokens();
    refresh.succeed();
    await expect(refresh.token).rejects.toMatchObject({ code: 'auth_expired' });
    expect(getTokens()).toBeNull();
  });

  it('does not log out a newer session when the old refresh token is rejected', async () => {
    const refresh = pendingRefresh();
    signIn('b');
    refresh.reject();
    await refresh.token;
    expect(getTokens()?.refreshToken).toBe('refresh-b');
  });

  it('refuses to hand a session the token of another account', async () => {
    localStorage.setItem(
      'ssp.tokens',
      JSON.stringify({ clientId: 'c', accessToken: 'other', refreshToken: 'r', expiresAt: Date.now() + 3_600_000, session: 's2' }),
    );
    await expect(getAccessToken(false, 's1')).rejects.toThrow('cambió');
    expect(await getAccessToken(false, 's2')).toBe('other');
  });

  it('leaves a newer sign-in intact when the old in-flight refresh uses the same refresh token', async () => {
    const current = getTokens()!;
    localStorage.setItem(tokenKey, JSON.stringify({ ...current, session: 'original' }));
    const refresh = pendingRefresh();
    localStorage.setItem(tokenKey, JSON.stringify({ ...current, session: 'replacement' }));
    refresh.reject();
    await expect(refresh.token).rejects.toMatchObject({ code: 'auth_expired' });
    expect(getTokens()?.session).toBe('replacement');
  });
});
