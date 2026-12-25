import { describe, expect, it, vi } from 'vitest';
import { runSync } from './sync-ci.js';

const env = { SPOTIFY_CLIENT_ID: 'ci-client', SPOTIFY_REFRESH_TOKEN: 'fake-refresh' };
const list = {
  id: 'smart', sourceId: 'liked', targetId: 'target', name: 'Smart', sort: 'source', match: 'all', limit: null,
  rules: [{ id: 'rule', field: 'title', op: 'contains', value: 'live' }],
};

function setup(definitions: unknown) {
  return {
    read: vi.fn().mockResolvedValue(JSON.stringify(definitions)),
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
      .mockResolvedValueOnce(Response.json({ total: 1 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    await expect(runSync({ ...options, env })).rejects.toThrow('Check that the sources and targets are available');
    expect(options.log).toHaveBeenCalledWith('Synced 0/1 smart playlists (0 track lists updated; 1 failed).');
  });
});
