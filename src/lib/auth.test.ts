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

beforeEach(() => signIn('a'));

describe('token refresh', () => {
  it('stores the refreshed token', async () => {
    const refresh = pendingRefresh();
    refresh.succeed();
    expect(await refresh.token).toBe('new');
    expect(getTokens()?.refreshToken).toBe('refresh-a');
  });

  it('does not undo a disconnect made while in flight', async () => {
    const refresh = pendingRefresh();
    logout();
    refresh.succeed();
    await expect(refresh.token).rejects.toThrow('cerrada');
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
});
