import { describe, expect, it, vi } from 'vitest';
import { runSync } from './sync-ci.js';

const env = { SPOTIFY_CLIENT_ID: 'ci-client', SPOTIFY_REFRESH_TOKEN: 'fake-refresh' };
const list = {
  id: 'smart', sourceId: 'liked', targetId: 'target', name: 'Smart', sort: 'source', match: 'all', limit: null,
  rules: [{ id: 'rule', field: 'title', op: 'contains', value: 'live' }],
};

function setup(definitions: unknown) {
  return {
    read: vi.fn((file: string) => Promise.resolve(file === 'play-counts.json' ? '{"counts":{},"seen":[]}' : JSON.stringify(definitions))),
    write: vi.fn().mockResolvedValue(undefined),
    fetcher: vi.fn<typeof fetch>(),
    log: vi.fn(),
  };
}

describe('scheduled sync', () => {
  it('skips an empty configuration without contacting Spotify or requiring secrets', async () => {
    const options = setup([]);
    await runSync({ ...options, env: {} });
    expect(options.read).toHaveBeenCalledWith('smart-playlists.json', 'utf8');
    expect(options.log).toHaveBeenCalledWith('No smart playlists configured; nothing to sync.');
    expect(options.fetcher).not.toHaveBeenCalled();
  });

  it('refreshes with PKCE and updates the existing target using the configured rules file', async () => {
    const options = setup([list]);
    const track = { type: 'track', id: 't', uri: 'spotify:track:t', name: 'Song live', duration_ms: 1000 };
    options.fetcher
      .mockResolvedValueOnce(Response.json({ access_token: 'ci-access', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ id: 'ci-account' }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(Response.json({ total: 1 }))
      .mockResolvedValueOnce(Response.json({ items: [{ id: 'target', name: 'Smart' }] }))
      .mockResolvedValueOnce(Response.json({ total: 1, items: [{ track }] }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    await runSync({ ...options, env: { ...env, SMART_PLAYLISTS_FILE: 'custom.json' } });
    expect(options.read).toHaveBeenCalledWith('custom.json', 'utf8');
    const [tokenUrl, request] = options.fetcher.mock.calls[0];
    expect(tokenUrl).toBe('https://accounts.spotify.com/api/token');
    expect(Object.fromEntries(request?.body as URLSearchParams)).toEqual({
      client_id: env.SPOTIFY_CLIENT_ID, refresh_token: env.SPOTIFY_REFRESH_TOKEN, grant_type: 'refresh_token',
    });
    expect(options.fetcher).toHaveBeenLastCalledWith('https://api.spotify.com/v1/playlists/target/items', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer ci-access' }),
      body: JSON.stringify({ uris: ['spotify:track:t'] }),
    }));
    expect(options.log).toHaveBeenCalledWith('Synced 1/1 smart playlists (1 track lists updated; 0 failed).');
    expect(options.write).not.toHaveBeenCalled();
  });

  it('fails before contacting Spotify when credentials are missing or there is no target', async () => {
    const options = setup([list]);
    await expect(runSync({ ...options, env: {} })).rejects.toThrow('Set the SPOTIFY_CLIENT_ID and SPOTIFY_REFRESH_TOKEN');
    const unsynced = setup([{ ...list, targetId: undefined }]);
    await expect(runSync({ ...unsynced, env })).rejects.toThrow('Sync in the web app and export again');
    expect(options.fetcher).not.toHaveBeenCalled();
    expect(unsynced.fetcher).not.toHaveBeenCalled();
  });

  it('fails without sending playlist requests when Spotify rejects the refresh token', async () => {
    const options = setup([list]);
    options.fetcher.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }));
    await expect(runSync({ ...options, env })).rejects.toMatchObject({ code: 'auth_expired' });
    expect(options.fetcher).toHaveBeenCalledTimes(1);
  });

  it('returns an error when syncAll reports a playlist failure', async () => {
    const options = setup([list]);
    options.fetcher
      .mockResolvedValueOnce(Response.json({ access_token: 'ci-access', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ id: 'ci-account' }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(Response.json({ total: 1 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    await expect(runSync({ ...options, env })).rejects.toThrow('Check that the sources and targets are available');
    expect(options.log).toHaveBeenCalledWith('Synced 0/1 smart playlists (0 track lists updated; 1 failed).');
  });

  it('collects plays without rules, writes a missing history file and does not rewrite a duplicate page', async () => {
    const options = setup([]);
    const uri = 'spotify:track:t';
    const played_at = '2026-01-01T00:00:00.000Z';
    const filename = 'custom-play-counts.json';
    let saved: string | undefined;
    options.read.mockImplementation(async (file) => {
      if (file !== filename) return '[]';
      if (saved === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return saved;
    });
    options.write.mockImplementation(async (_file, data) => { saved = data; });
    options.fetcher.mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/token') return Response.json({ access_token: 'ci-access', expires_in: 3600 });
      if (path === '/v1/me') return Response.json({ id: 'ci-account' });
      return Response.json({ items: [{ played_at, track: { id: 't', type: 'track', uri } }] });
    });
    const args = { ...options, env: { ...env, PLAY_COUNTS_FILE: filename } };
    await runSync(args);
    expect(options.write).toHaveBeenCalledExactlyOnceWith(filename,
      `${JSON.stringify({ counts: { [uri]: 1 }, seen: [`${played_at}|${uri}`], userId: 'ci-account' })}\n`, 'utf8');
    await runSync(args);
    expect(options.write).toHaveBeenCalledTimes(1);
  });

  it('warns on a missing history scope without overwriting stored counts', async () => {
    const options = setup([]);
    options.fetcher
      .mockResolvedValueOnce(Response.json({ access_token: 'ci-access', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ id: 'ci-account' }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Insufficient client scope' } }, { status: 403 }));
    await runSync({ ...options, env });
    expect(options.log).toHaveBeenCalledWith(expect.stringContaining('user-read-recently-played'));
    expect(options.write).not.toHaveBeenCalled();
  });

  it('resets both counts and seen plays when scheduled credentials switch accounts', async () => {
    const options = setup([]);
    const uri = 'spotify:track:t';
    const played_at = '2026-01-01T00:00:00.000Z';
    const key = `${played_at}|${uri}`;
    options.read.mockImplementation(async (file) => file === 'play-counts.json'
      ? JSON.stringify({ counts: { [uri]: 7, 'spotify:track:old': 2 }, seen: [key], userId: 'previous-account' })
      : '[]');
    options.fetcher
      .mockResolvedValueOnce(Response.json({ access_token: 'ci-access', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ id: 'new-account' }))
      .mockResolvedValueOnce(Response.json({ items: [{ played_at, track: { id: 't', type: 'track', uri } }] }));
    await runSync({ ...options, env });
    expect(options.fetcher).toHaveBeenNthCalledWith(2, 'https://api.spotify.com/v1/me', expect.anything());
    expect(options.write).toHaveBeenCalledExactlyOnceWith('play-counts.json',
      `${JSON.stringify({ counts: { [uri]: 1 }, seen: [key], userId: 'new-account' })}\n`, 'utf8');
  });
});
