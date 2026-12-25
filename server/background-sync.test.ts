import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from './index.js';

const rule = { id: 'r1', field: 'artist', op: 'is', value: 'Matching Band' };
const list = { id: 'smart', name: 'Smart list', sourceId: 'source', match: 'all', sort: 'source', limit: null, rules: [rule] };
const tokens = (expiresAt = Date.now() + 3_600_000) => ({ clientId: 'client', accessToken: 'first', refreshToken: 'initial-refresh', expiresAt });
const json = (data: unknown, status = 200) => Response.json(data, { status });

function spotifyMock() {
  let source = ['old', 'kept'];
  let sourceVersion = 1;
  let targetVersion = 1;
  const mock = {
    targets: new Map<string, { name: string; tracks: string[] }>(),
    refreshes: [] as string[],
    calls: 0,
    blocked: false,
    profileBlocked: false,
    refreshedUser: 'lucas',
    rejectAccess: '',
    expiresIn: 3600,
    revoke: false,
    refreshError: '',
    rateLimit: false,
    noTopScope: false,
    noRecentScope: false,
    recent: [] as { track: { type: string; id: string; uri: string }; played_at: string }[],
    setSource(tracks: string[]) {
      source = tracks;
      sourceVersion++;
    },
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      mock.calls++;
      if (url.hostname === 'accounts.spotify.com' && url.pathname === '/api/token') {
        const body = init?.body as URLSearchParams;
        const token = body.get('refresh_token')!;
        mock.refreshes.push(token);
        if (mock.refreshError) return json({ error: mock.refreshError }, 400);
        if (mock.revoke || (token === 'other-app-refresh' && body.get('client_id') !== 'other-client')) {
          return json({ error: 'invalid_grant' }, 400);
        }
        const version = mock.refreshes.length;
        return json({ access_token: `access-${version}`, refresh_token: `refresh-${version}`, expires_in: mock.expiresIn });
      }
      if (mock.rejectAccess && new Headers(init?.headers).get('Authorization') === `Bearer ${mock.rejectAccess}`) {
        return json({ error: { message: 'Expired' } }, 401);
      }
      if (url.pathname === '/v1/me') {
        if (mock.profileBlocked) return json({ error: { message: 'Unavailable' } }, 503);
        const refreshed = new Headers(init?.headers).get('Authorization')?.startsWith('Bearer access-');
        return json({ id: refreshed ? mock.refreshedUser : 'lucas', display_name: 'Lucas' });
      }
      if (url.hostname === 'musicbrainz.org') {
        if (url.pathname === '/ws/2/url') {
          return json({ urls: ['matching-band', 'other-band'].map((id) => ({ resource: `https://open.spotify.com/artist/${id}`, relations: [{ artist: { id } }] })) });
        }
        return json({ artists: [{ id: 'matching-band', name: 'Matching Band', tags: [{ name: 'rock', count: 3 }] }] });
      }
      if (url.pathname === '/v1/me/top/tracks') {
        if (mock.noTopScope) return json({ error: { message: 'Insufficient client scope' } }, 403);
        return json({ items: [{ id: 'kept', uri: 'spotify:track:kept', type: 'track' }] });
      }
      if (url.pathname === '/v1/me/player/recently-played') {
        if (mock.noRecentScope) return json({ error: { message: 'Insufficient client scope' } }, 403);
        return json({ items: mock.recent });
      }
      if (url.pathname === '/v1/me/tracks') return json({ total: 0, items: [], next: null });
      if (url.pathname === '/v1/me/playlists' && method === 'GET') {
        if (mock.rateLimit) return new Response(null, { status: 429, headers: { 'Retry-After': '45' } });
        if (mock.blocked) return json({ error: { message: 'Unavailable' } }, 503);
        return json({
          items: [
            { id: 'source', name: 'Source', snapshot_id: `source-${sourceVersion}`, items: { total: source.length } },
            ...[...mock.targets].map(([id, target]) => ({
              id, name: target.name, snapshot_id: `target-${targetVersion}`, items: { total: target.tracks.length },
            })),
          ],
          next: null,
        });
      }
      if (url.pathname === '/v1/me/playlists' && method === 'POST') {
        const { name } = JSON.parse(String(init?.body));
        const id = `target-${mock.targets.size + 1}`;
        mock.targets.set(id, { name, tracks: [] });
        return json({ id, name }, 201);
      }
      const [, id] = /^\/v1\/playlists\/([\w-]+)\/items$/.exec(url.pathname) ?? [];
      const target = mock.targets.get(id);
      if (id && method === 'GET') {
        const uris = id === 'source' ? source.map((track) => `spotify:track:${track}`) : target?.tracks ?? [];
        return json({ items: uris.map((uri) => {
          const track = uri.split(':').at(-1)!;
          return {
            added_at: track === 'kept' ? '2026-01-02T00:00:00Z' : '2026-01-01T00:00:00Z',
            item: { id: track, uri, name: track, type: 'track', duration_ms: 60_000, artists: [{ id: track === 'other' ? 'other-band' : 'matching-band', name: track === 'other' ? 'Other Band' : 'Matching Band' }] },
          };
        }), next: null });
      }
      if (target && ['PUT', 'POST', 'DELETE'].includes(method)) {
        const { uris, items } = JSON.parse(String(init?.body));
        if (method === 'DELETE') target.tracks = target.tracks.filter((uri) => !items.some((entry: { uri: string }) => entry.uri === uri));
        else target.tracks = method === 'POST' ? [...target.tracks, ...uris] : uris;
        return json({ snapshot_id: `target-${++targetVersion}` });
      }
      if (url.pathname === '/v1/playlists/target-1' && method === 'PUT') {
        mock.targets.get('target-1')!.name = JSON.parse(String(init?.body)).name;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected Spotify request: ${method} ${url}`);
    },
  };
  return mock;
}

describe('server-only Spotify sync', () => {
  const interval = 50;
  let dataDir: string;
  let sessionKey: string;
  let base: string;
  let spotify: ReturnType<typeof spotifyMock>;
  let close: (() => Promise<void>) | undefined;
  const file = () => path.join(dataDir, 'state.json');
  const saved = () => JSON.parse(readFileSync(file(), 'utf8'))[0];
  const targetTracks = () => spotify.targets.get('target-1')?.tracks;

  async function listen(startScheduler = true) {
    const { app, stop } = createServer({ dataDir, syncIntervalMs: interval, fetcher: spotify.fetch, startScheduler, genreGapMs: 0 });
    const listener = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => listener.once('listening', resolve));
    base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/api`;
    close = async () => {
      await stop();
      await new Promise<void>((resolve, reject) => listener.close((error?: Error) => error ? reject(error) : resolve()));
      close = undefined;
    };
  }

  function api(route: string, method = 'GET', body?: unknown, key = sessionKey) {
    return fetch(`${base}/${route}`, {
      method,
      headers: {
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function connect(expiresAt?: number) {
    const result = await api('auth/session', 'POST', tokens(expiresAt));
    expect(result.status).toBe(200);
    const session = await result.json();
    expect(session).toMatchObject({ connected: true, user: { id: 'lucas', name: 'Lucas' } });
    expect(session).not.toHaveProperty('tokens');
    sessionKey = session.sessionKey;
  }

  beforeEach(() => {
    vi.stubEnv('SPOTIFY_CLIENT_ID', undefined);
    dataDir = mkdtempSync(path.join(tmpdir(), 'smart-playlists-'));
    spotify = spotifyMock();
    sessionKey = '';
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await close?.();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('persists background plays even without rules, and resumes without double-counting after restart', async () => {
    const track = { type: 'track', id: 'kept', uri: 'spotify:track:kept' };
    const first = { track, played_at: '2026-01-01T00:00:00.000Z' };
    spotify.recent = [first];
    await listen();
    await connect();
    await vi.waitFor(() => expect(saved().playHistory?.counts).toEqual({ [track.uri]: 1 }));
    await close?.();
    spotify.recent.push({ track, played_at: '2026-01-01T00:04:00.000Z' });
    await listen(false);
    const result = await (await api('sync', 'POST', { force: true })).json();
    expect(result).toMatchObject({ playCounts: { [track.uri]: 2 }, smartPlaylists: [] });
    expect(result).not.toHaveProperty('playHistory');
    expect(saved().playHistory.counts).toEqual({ [track.uri]: 2 });
  });

  it('does not change a play-count playlist when Spotify denies the scope', async () => {
    await listen(false);
    await connect();
    const kept = { type: 'track', id: 'kept', uri: 'spotify:track:kept' };
    spotify.recent = [{ track: kept, played_at: '2026-01-01T00:00:00.000Z' }];
    spotify.setSource(['old', 'kept']);
    const rules = [{ id: 'plays', field: 'playCount', op: 'after', value: '0' }];
    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [{ ...list, rules }] })).status).toBe(200);
    await api('sync', 'POST', { force: true });
    expect(targetTracks()).toEqual([kept.uri]);
    spotify.noRecentScope = true;
    const result = await (await api('sync', 'POST', { force: true })).json();
    expect(result).toMatchObject({
      playCounts: { [kept.uri]: 1 },
      playCountsError: expect.stringContaining('user-read-recently-played'),
      smartPlaylists: [{ error: expect.stringContaining('vuelve a conectar') }],
    });
    expect(targetTracks()).toEqual([kept.uri]);
  });

  it('saves and syncs unrelated playlists while the recent plays scope is missing', async () => {
    await listen(false);
    await connect();
    spotify.noRecentScope = true;
    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [list] })).status).toBe(200);
    const result = await (await api('sync', 'POST', { force: true })).json();
    expect(result).toMatchObject({
      lastError: null,
      playCountsError: expect.stringContaining('user-read-recently-played'),
      smartPlaylists: [{ targetId: 'target-1' }],
    });
    expect(result.smartPlaylists[0].error).toBeUndefined();
  });

  it('creates and updates a target on scheduled ticks with no browser, then resumes after restart', async () => {
    await listen();
    expect(await (await api('health')).json()).toEqual({ ok: true, scheduler: { running: true, intervalMs: interval }, accounts: 0 });
    await connect();
    spotify.blocked = true;
    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [list] })).status).toBe(200);
    expect(await (await api('sync', 'POST')).json()).toMatchObject({ lastError: expect.stringContaining('503') });
    expect(spotify.targets.size).toBe(0);
    spotify.blocked = false;

    await vi.waitFor(() => {
      expect(targetTracks()).toEqual(['spotify:track:old', 'spotify:track:kept']);
      expect(saved().log[0].kind).toBe('created');
    });
    spotify.setSource(['kept', 'added', 'other']);
    await vi.waitFor(() => {
      expect(targetTracks()).toEqual(['spotify:track:kept', 'spotify:track:added']);
      expect(saved().log[0]).toMatchObject({ kind: 'updated', message: '+1 agregados, −1 quitados' });
    });
    expect(saved()).toMatchObject({
      lastRun: expect.any(String),
      tokens: { refreshToken: 'refresh-1' },
      smartPlaylists: [{ targetId: 'target-1', trackCount: 2, lastSync: expect.any(String) }],
    });
    expect(saved().sessionHash).not.toBe(sessionKey);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect((await api('state')).headers.get('Cache-Control')).toBe('no-store');
    await close?.();

    spotify.setSource([]);
    await listen();
    await vi.waitFor(() => {
      expect(targetTracks()).toEqual([]);
      expect(saved().smartPlaylists[0]).toMatchObject({ targetId: 'target-1', trackCount: 0 });
    });
    expect(spotify.targets.size).toBe(1);
    expect(await (await api('state')).json()).toMatchObject({ connected: true, smartPlaylists: [{ targetId: 'target-1' }] });
  });

  it('refreshes near expiry and on concurrent Spotify 401s, and persists token rotation', async () => {
    await listen(false);
    spotify.expiresIn = 30;
    await connect();
    spotify.expiresIn = 3600;
    expect(await (await api('auth/token')).json()).toMatchObject({ accessToken: 'access-2' });
    expect(saved().tokens.refreshToken).toBe('refresh-2');
    expect(spotify.refreshes).toEqual(['initial-refresh', 'refresh-1']);

    await connect();
    spotify.rejectAccess = 'access-3';
    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [list] })).status).toBe(200);
    await Promise.all([api('sync', 'POST', { force: true }), api('sync', 'POST')]);
    expect(spotify.refreshes).toEqual(['initial-refresh', 'refresh-1', 'initial-refresh', 'refresh-3']);
    expect(saved().tokens.refreshToken).toBe('refresh-4');
    expect(spotify.targets.size).toBe(1);
    expect(await (await api('auth/token?force=1')).json()).toMatchObject({ accessToken: 'access-5' });
    expect(spotify.refreshes.at(-1)).toBe('refresh-4');
  });

  it('syncs genre and top tracks rules, and keeps the playlist when the permission is missing', async () => {
    await listen(false);
    await connect();
    spotify.setSource(['old', 'kept', 'other']);
    const rules = [{ id: 'g', field: 'genre', op: 'contains', value: 'rock' }];
    const put = (next: unknown[]) => api('smart-playlists', 'PUT', { smartPlaylists: [{ ...list, rules: next }] });
    expect((await put([{ id: 't', field: 'topTracks', op: 'is', value: 'forever' }])).status).toBe(400);
    expect((await put(rules)).status).toBe(200);
    await api('sync', 'POST', { force: true });
    expect(targetTracks()).toEqual(['spotify:track:old', 'spotify:track:kept']);

    spotify.noTopScope = true;
    expect((await put([...rules, { id: 't', field: 'topTracks', op: 'is', value: 'short_term' }])).status).toBe(200);
    const denied = await (await api('sync', 'POST', { force: true })).json();
    expect(denied).toMatchObject({ connected: true, smartPlaylists: [{ error: expect.stringContaining('vuelve a conectar') }] });
    expect(targetTracks()).toEqual(['spotify:track:old', 'spotify:track:kept']);

    spotify.noTopScope = false;
    await api('sync', 'POST', { force: true });
    expect(targetTracks()).toEqual(['spotify:track:kept']);
  });

  it('records invalid_grant and does not continue syncing after logout', async () => {
    await listen();
    await connect();
    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [list] })).status).toBe(200);
    expect((await api('sync', 'POST')).status).toBe(200);
    spotify.revoke = true;
    expect((await api('auth/token?force=1')).status).toBe(401);
    expect(await (await api('state')).json()).toMatchObject({
      connected: false,
      lastError: expect.stringContaining('Vuelve a conectar'),
      log: [expect.objectContaining({ kind: 'error' }), expect.objectContaining({ kind: 'created' })],
    });
    expect(saved()).not.toHaveProperty('tokens');

    spotify.revoke = false;
    await connect();
    expect((await api('auth/session', 'DELETE')).status).toBe(204);
    expect((await api('state')).status).toBe(401);
    expect(saved()).not.toHaveProperty('tokens');
    const calls = spotify.calls;
    spotify.setSource(['added']);
    await new Promise((resolve) => setTimeout(resolve, interval * 3));
    expect(spotify.calls).toBe(calls);
    expect(targetTracks()).toEqual(['spotify:track:old', 'spotify:track:kept']);
  });

  it('persists a rotated token before profile verification and retries verification after restart', async () => {
    await listen(false);
    await connect();
    spotify.profileBlocked = true;
    const failed = await api('auth/token?force=1');
    expect(failed.ok).toBe(false);
    expect(await failed.text()).not.toContain('access-2');
    expect(saved().tokens).toMatchObject({ refreshToken: 'refresh-2', pendingVerification: true });
    await close?.();
    await listen(false);

    spotify.profileBlocked = false;
    expect(await (await api('auth/token')).json()).toMatchObject({ accessToken: 'access-2' });
    expect(saved().tokens).not.toHaveProperty('pendingVerification');
    expect(await (await api('auth/token?force=1')).json()).toMatchObject({ accessToken: 'access-3' });
    expect(spotify.refreshes).toEqual(['initial-refresh', 'refresh-1', 'refresh-2']);

    spotify.refreshedUser = 'other-account';
    expect((await api('auth/token?force=1')).status).toBe(401);
    expect(saved()).not.toHaveProperty('tokens');
  });

  it.each(['invalid_client', 'invalid_request'])('clears rejected server credentials on %s', async (reason) => {
    await listen(false);
    await connect();
    spotify.refreshError = reason;
    const result = await api('auth/token?force=1');
    const invalidClient = reason === 'invalid_client';
    expect(result.status).toBe(invalidClient ? 400 : 401);
    if (invalidClient) expect(await result.json()).toMatchObject({ code: 'invalid_client' });
    expect(await (await api('state')).json()).toMatchObject({
      connected: false, lastErrorCode: invalidClient ? 'invalid_client' : 'auth_expired',
    });
    expect(saved()).not.toHaveProperty('tokens');
  });

  it('reports the background cooldown without issuing more Spotify requests or deleting credentials', async () => {
    await listen(false);
    await connect();
    spotify.rateLimit = true;
    await api('smart-playlists', 'PUT', { smartPlaylists: [list] });
    const first = await api('sync', 'POST', { force: true });
    expect(await first.json()).toMatchObject({ connected: true, retryAfterSec: 45 });
    const calls = spotify.calls;
    expect(await (await api('sync', 'POST', { force: true })).json()).toMatchObject({ retryAfterSec: 45 });
    const token = await api('auth/token?force=1');
    expect(token.status).toBe(429);
    expect(token.headers.get('Retry-After')).toBe('45');
    expect(spotify.calls).toBe(calls);
    expect(saved().tokens.refreshToken).toBe('refresh-1');
  });

  it('keeps the session available for retry when a disconnect cannot be persisted', async () => {
    await listen(false);
    await connect();
    const before = saved();
    const temporary = `${file()}.tmp`;
    mkdirSync(temporary);
    expect((await api('auth/session', 'DELETE')).status).toBe(500);
    expect(await (await api('state')).json()).toMatchObject({ connected: true });
    expect(saved()).toEqual(before);

    rmdirSync(temporary);
    expect((await api('auth/session', 'DELETE')).status).toBe(204);
    expect(saved()).not.toHaveProperty('tokens');
    expect(saved()).not.toHaveProperty('sessionHash');
    await close?.();
    await listen(false);
    expect((await api('state')).status).toBe(401);
  });

  it('rejects a different Spotify Client ID before verification when the server is configured', async () => {
    await listen(false);
    vi.stubEnv('SPOTIFY_CLIENT_ID', 'client');
    expect((await api('auth/session', 'POST', { ...tokens(), clientId: 'other-client' })).status).toBe(403);
    expect(spotify.calls).toBe(0);
    expect((await api('auth/session', 'POST', { ...tokens(), refreshToken: 'other-app-refresh' })).status).toBe(401);
    await connect();
    expect(saved().clientId).toBe('client');
  });

  it('retains an account’s Client ID restriction after logout and restart', async () => {
    await listen(false);
    await connect();
    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [list] })).status).toBe(200);
    expect((await api('auth/session', 'DELETE')).status).toBe(204);
    await close?.();
    await listen(false);
    const wrongApp = await api('auth/session', 'POST', { ...tokens(), clientId: 'other-client' });
    expect(wrongApp.status).toBe(403);
    expect(await wrongApp.json()).not.toHaveProperty('smartPlaylists');
    await connect();
    expect(await (await api('state')).json()).toMatchObject({ smartPlaylists: [{ id: list.id }] });
  });

  it('only acknowledges a browser migration when it actually imports the rules', async () => {
    await listen(false);
    await connect();
    const migrate = { smartPlaylists: [list], migrate: true };
    expect(await (await api('state')).json()).toMatchObject({ canImport: true });
    expect(await (await api('smart-playlists', 'PUT', migrate)).json()).toMatchObject({
      imported: true,
      canImport: false,
      smartPlaylists: [{ id: list.id }],
    });
    expect(await (await api('smart-playlists', 'PUT', { ...migrate, smartPlaylists: [{ ...list, id: 'other' }] })).json())
      .toMatchObject({ imported: false, canImport: false, smartPlaylists: [{ id: list.id }] });
  });

  it('requires the session key, validates definitions, and preserves managed data unless recreating', async () => {
    await listen(false);
    expect((await api('auth/session', 'POST', {})).status).toBe(400);
    await connect();
    for (const [route, method] of [['state', 'GET'], ['auth/token', 'GET'], ['smart-playlists', 'PUT'], ['sync', 'POST'], ['auth/session', 'DELETE']]) {
      expect((await api(`${route}?userId=lucas`, method, undefined, '')).status).toBe(401);
      expect((await api(`${route}?userId=another`, method)).status).toBe(401);
    }
    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [null] })).status).toBe(400);
    expect(await (await api('sync', 'POST')).json()).toMatchObject({ smartPlaylists: [], lastRun: null });

    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [list] })).status).toBe(200);
    await api('sync', 'POST');
    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [{ ...list, name: 'Renamed', targetId: 'ignored' }] })).status).toBe(200);
    expect(await (await api('sync', 'POST')).json()).toMatchObject({
      smartPlaylists: [{ targetId: 'target-1' }],
    });
    expect(spotify.targets.get('target-1')?.name).toBe('Renamed');
    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [{ ...list, targetId: null }] })).status).toBe(200);
    expect(await (await api('sync', 'POST')).json()).toMatchObject({ smartPlaylists: [{ targetId: 'target-2' }] });
    await api('smart-playlists', 'PUT', { smartPlaylists: [] });
    expect(await (await api('smart-playlists', 'PUT', { smartPlaylists: [list], migrate: true })).json())
      .toMatchObject({ imported: false, canImport: false, smartPlaylists: [] });
  });

  it('saves and syncs nested rules, dates added, and fractional time limits', async () => {
    await listen(false);
    await connect();
    const definition = {
      ...list,
      rules: [{ id: 'group', match: 'any', rules: [
        { ...rule, op: 'endsWith', value: 'Band' },
        { id: 'date', field: 'added', op: 'after', value: '2025-12-31' },
      ] }],
      sort: 'addedDesc',
      limit: 1.5,
      limitUnit: 'minutes',
    };
    const result = await api('smart-playlists', 'PUT', { smartPlaylists: [definition] });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ smartPlaylists: [definition] });
    expect((await api('sync', 'POST')).status).toBe(200);
    expect(targetTracks()).toEqual(['spotify:track:kept']);
  });

  it('rejects malformed rule groups and invalid limit or sort options', async () => {
    await listen(false);
    await connect();
    for (const patch of [
      { rules: [{ id: 'group', match: 'all', rules: [] }] },
      { rules: [{ id: 'group', match: 'any', rules: [null] }] },
      { rules: [{ ...rule, op: 'inLast' }] },
      { limit: 1.5, limitUnit: 'tracks' },
      { limit: 1, limitUnit: 'weeks' },
      { sort: 'constructor' },
    ]) {
      expect((await api('smart-playlists', 'PUT', { smartPlaylists: [{ ...list, ...patch }] })).status).toBe(400);
    }
    expect((await api('smart-playlists', 'PUT', { smartPlaylists: [] })).status).toBe(200);
    expect(await (await api('state')).json()).toMatchObject({ smartPlaylists: [] });
  });
});
