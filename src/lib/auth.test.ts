import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAccessToken, getTokens, logout } from './auth';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
});

const signIn = (name: string) =>
  localStorage.setItem(
    'ssp.tokens',
    JSON.stringify({ userId: name, sessionKey: name }),
  );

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

beforeEach(() => signIn('a'));

describe('token refresh', () => {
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
    await expect(refresh.token).rejects.toThrow('cerrada');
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
    localStorage.setItem('ssp.tokens', JSON.stringify(legacy));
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
});
