import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATE_UNITS, FIELD_LABELS, LIMIT_UNITS, SORT_LABELS, opsFor } from '../src/lib/labels';
import { isRelativeDateOp, TOP_RANGES } from '../src/lib/rules';
import { openStore } from './store.js';
import { ApiError, createSyncService } from './sync-service.js';

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

const text = (value) => typeof value === 'string' && value.trim().length > 0;
const spotifyId = (value) => typeof value === 'string' && /^[\w-]+$/.test(value);
const isMatch = (match) => match === 'all' || match === 'any';
const hasKey = (options, key) => typeof key === 'string' && Object.hasOwn(options, key);
const isRule = (rule) => {
  if (!rule || !text(rule.id)) return false;
  if ('rules' in rule) {
    return isMatch(rule.match) && Array.isArray(rule.rules) && rule.rules.length > 0 && rule.rules.every(isRule);
  }
  return hasKey(FIELD_LABELS, rule.field) && hasKey(opsFor(rule.field), rule.op) &&
    typeof rule.value === 'string' && (rule.value2 === undefined || typeof rule.value2 === 'string') &&
    (rule.field !== 'topTracks' || hasKey(TOP_RANGES, rule.value)) &&
    (!isRelativeDateOp(rule.op) || !rule.value2 || hasKey(DATE_UNITS, rule.value2));
};
const isLimit = (limit, unit = 'tracks') =>
  hasKey(LIMIT_UNITS, unit) && (limit === null ||
    (Number.isFinite(limit) && limit > 0 && (unit !== 'tracks' || Number.isInteger(limit))));
const isList = (list) => list && text(list.id) && text(list.name) && spotifyId(list.sourceId) &&
  isMatch(list.match) && hasKey(SORT_LABELS, list.sort) && isLimit(list.limit, list.limitUnit) &&
  (list.targetId == null || spotifyId(list.targetId)) &&
  Array.isArray(list.rules) && list.rules.every(isRule);

export function createServer({
  dataDir,
  syncIntervalMs = Number(process.env.SYNC_INTERVAL_MS ?? 60_000),
  fetcher,
  distDir = dist,
  startScheduler = true,
  genreGapMs,
} = {}) {
  if (!Number.isInteger(syncIntervalMs) || syncIntervalMs < 1 || syncIntervalMs > 2_147_483_647) {
    throw new Error('SYNC_INTERVAL_MS must be an integer between 1 and 2147483647.');
  }
  const app = express();
  const service = createSyncService({
    store: openStore(dataDir),
    fetcher,
    intervalMs: syncIntervalMs,
    startScheduler,
    genreGapMs,
  });
  const accountFor = (req) => service.authorize(req.get('Authorization'), req.query.userId ?? req.body?.userId);

  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, express.json());
  app.get('/api/health', (_req, res) => res.json({ ok: true, ...service.health() }));
  app.get('/api/config', (_req, res) => res.json({ spotifyClientId: process.env.SPOTIFY_CLIENT_ID ?? '' }));
  app.post('/api/auth/session', async (req, res) => {
    const { clientId, accessToken, refreshToken, expiresAt } = req.body ?? {};
    if (![clientId, accessToken, refreshToken].every(text) || !Number.isFinite(expiresAt)) {
      throw new ApiError(400, 'La sesión de Spotify no es válida.');
    }
    res.json(await service.register({ clientId, accessToken, refreshToken, expiresAt }));
  });
  app.get('/api/auth/token', async (req, res) => {
    const account = accountFor(req);
    const { accessToken, expiresAt } = await service.getToken(account, req.query.force === '1');
    res.json({ accessToken, expiresAt, user: account.user });
  });
  app.delete('/api/auth/session', async (req, res) => {
    await service.remove(accountFor(req), req.get('Authorization'));
    res.sendStatus(204);
  });
  app.get('/api/state', (req, res) => res.json(service.state(accountFor(req))));
  app.put('/api/smart-playlists', async (req, res) => {
    const account = accountFor(req);
    const { smartPlaylists, migrate } = req.body ?? {};
    if (!Array.isArray(smartPlaylists) || !smartPlaylists.every(isList) ||
      new Set(smartPlaylists.map((list) => list.id)).size !== smartPlaylists.length) {
      throw new ApiError(400, 'Las playlists inteligentes no son válidas.');
    }
    res.json(await service.update(account, smartPlaylists, migrate === true, req.get('Authorization')));
  });
  app.post('/api/sync', async (req, res) => {
    const account = accountFor(req);
    if (!account.tokens) throw new ApiError(401, account.lastError ?? 'Vuelve a conectar Spotify.');
    await service.run(account, req.body?.force === true);
    accountFor(req);
    res.json(service.state(account));
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

  app.use(express.static(distDir, { redirect: false }));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.sendFile(path.resolve(distDir, 'index.html'));
  });
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status ?? (error.code === 'network' ? 502 : 500);
    if (error.code === 'rate_limited') res.set('Retry-After', String(error.retryAfterSec));
    res.status(status).json({
      error: error instanceof ApiError || error.name === 'SpotifyError'
        ? error.message : status === 400 ? 'Solicitud no válida.' : 'Error del servidor.',
      ...(error.code === 'invalid_client' || error.code === 'network' ? { code: error.code } : {}),
    });
  });
  return { app, stop: service.stop };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { app, stop } = createServer();
  const port = Number(process.env.PORT ?? 3000);
  const server = app.listen(port, () => console.log(`Listening on http://127.0.0.1:${port}`));
  const shutdown = () => {
    server.close();
    void stop();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
