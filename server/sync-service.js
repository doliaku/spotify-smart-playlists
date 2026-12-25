import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createSpotifyProvider, SpotifyError } from '../src/lib/spotify';
import { expiredSession, rateLimited, rejectedClient, retryAfterSeconds, spotifyNetworkError } from '../src/lib/errors';
import { syncAll } from '../src/lib/sync';
import { createGenreLookup } from '../src/lib/genres';
import { emptyPlayHistory, normalizePlayHistory } from '../src/lib/plays';
import { LIKED_ID } from '../src/lib/types';

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const hash = (key) => createHash('sha256').update(key).digest('hex');
const reconnect = 'Sesión de Spotify cerrada. Vuelve a conectar.';
const wrongClient = () => new ApiError(403, 'Esta cuenta debe conectarse con el mismo Client ID de Spotify.', 'invalid_client');
const expired = (tokens) => tokens.expiresAt <= Date.now() + 60_000;
const managed = ['targetId', 'lastSync', 'trackCount', 'error'];

export function createSyncService({ store, fetcher = fetch, intervalMs, startScheduler, genreGapMs }) {
  const { accounts, save } = store;
  for (const account of accounts.values()) account.playHistory = normalizePlayHistory(account.playHistory);
  const locks = new Map();
  const refreshing = new Map();
  const providers = new Map();
  const playCountsErrors = new Map();
  const running = new Map();
  const cooldowns = new Map();
  const spotifyFetch = (url, init) => fetcher(url, { ...init, signal: AbortSignal.timeout(20_000) });
  const lookupGenres = createGenreLookup(spotifyFetch, genreGapMs);

  function exclusive(id, action) {
    const task = (locks.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
    locks.set(id, task);
    const release = () => {
      if (locks.get(id) === task) locks.delete(id);
    };
    void task.then(release, release);
    return task;
  }

  function log(account, entry) {
    account.log = [{ ...entry, id: randomUUID(), at: new Date().toISOString() }, ...account.log].slice(0, 100);
    save();
  }

  function remaining(id) {
    return Math.max(0, Math.ceil(((cooldowns.get(id) ?? 0) - Date.now()) / 1000));
  }

  function rememberCooldown(id, error) {
    if (error.code !== 'rate_limited' || !error.retryAfterSec) return;
    cooldowns.set(id, Math.max(cooldowns.get(id) ?? 0, Date.now() + error.retryAfterSec * 1000));
  }

  function invalidate(account, tokens, error) {
    if (account.tokens !== tokens) return;
    delete account.tokens;
    providers.delete(account.user.id);
    account.lastErrorCode = error.code === 'invalid_client' ? 'invalid_client' : 'auth_expired';
    account.lastError = account.lastErrorCode === 'invalid_client' ? error.message : reconnect;
    log(account, { playlistName: 'Spotify', kind: 'error', message: account.lastError });
  }

  async function refresh(tokens) {
    const response = await spotifyFetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: tokens.clientId,
        refresh_token: tokens.refreshToken,
      }),
    }).catch(() => { throw spotifyNetworkError(); });
    const data = await response.json().catch(() => ({}));
    if (data?.error === 'invalid_client') throw rejectedClient(response.status);
    if (data?.error === 'invalid_grant' || [400, 401].includes(response.status)) throw expiredSession(401);
    if (response.status === 429) throw rateLimited(retryAfterSeconds(response.headers.get('Retry-After')));
    if (!response.ok || !data?.access_token || !Number.isFinite(data.expires_in)) {
      throw new ApiError(502, `Spotify no pudo renovar la sesión (${response.status}).`);
    }
    return {
      ...tokens,
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? tokens.refreshToken,
      expiresAt: Date.now() + data.expires_in * 1_000,
    };
  }

  async function getToken(account, force = false, rejectedToken) {
    const id = account.user.id;
    const wait = remaining(id);
    if (wait) throw rateLimited(wait, true);
    if (refreshing.has(id)) return refreshing.get(id);
    const { tokens } = account;
    if (!tokens) throw new ApiError(401, reconnect);
    if (!tokens.pendingVerification && !expired(tokens) &&
      (!force || (rejectedToken && rejectedToken !== tokens.accessToken))) return tokens;

    const promise = (async () => {
      let current = tokens;
      try {
        if (!tokens.pendingVerification || expired(tokens)) {
          const next = await refresh(tokens);
          if (account.tokens !== tokens) throw new ApiError(401, reconnect);
          current = account.tokens = { ...next, pendingVerification: true };
          save();
        }
        // The original access and refresh tokens came from the browser, so keep the rotated token but don't use it for writes until its account is verified.
        const user = await createSpotifyProvider(async () => current.accessToken, spotifyFetch).getUser();
        if (user.id !== id || account.tokens !== current) throw new ApiError(401, reconnect);
        delete current.pendingVerification;
        save();
        return current;
      } catch (error) {
        if (error.status === 401 || error.code === 'invalid_client') invalidate(account, current, error);
        rememberCooldown(id, error);
        throw error;
      } finally {
        refreshing.delete(id);
      }
    })();
    refreshing.set(id, promise);
    return promise;
  }

  function providerFor(account) {
    const id = account.user.id;
    if (!providers.has(id)) {
      const provider = createSpotifyProvider(
        async (force, rejectedToken) => (await getToken(account, force, rejectedToken)).accessToken,
        spotifyFetch,
        (rejectedToken) => {
          const tokens = account.tokens;
          if (tokens?.accessToken === rejectedToken) invalidate(account, tokens, expiredSession(401));
        },
        lookupGenres,
        {
          get: () => account.playHistory,
          save: (history) => {
            const previous = account.playHistory;
            account.playHistory = history;
            try {
              save();
            } catch (error) {
              account.playHistory = previous;
              throw error;
            }
          },
        },
      );
      const { getTracks } = provider;
      provider.getTracks = (playlistId, force) => getTracks(playlistId, force || playlistId === LIKED_ID);
      providers.set(id, provider);
    }
    return providers.get(id);
  }

  function state(account) {
    return {
      connected: Boolean(account.tokens),
      user: account.user,
      smartPlaylists: account.smartPlaylists,
      canImport: !account.configured && !account.smartPlaylists.length,
      log: account.log,
      lastRun: account.lastRun ?? null,
      lastError: account.lastError ?? playCountsErrors.get(account.user.id) ?? null,
      playCounts: account.playHistory.counts,
      playCountsError: playCountsErrors.get(account.user.id),
      lastErrorCode: account.lastErrorCode,
      retryAfterSec: remaining(account.user.id),
      syncing: running.has(account.user.id),
      intervalMs,
    };
  }

  function run(account, force = false) {
    const id = account.user.id;
    const current = running.get(id);
    if (current && (!force || current.force)) return current.promise;
    const promise = exclusive(id, async () => {
      if (!account.tokens || remaining(id)) return;
      try {
        const provider = providerFor(account);
        try {
          await provider.recordRecentlyPlayed(force);
          playCountsErrors.delete(id);
        } catch (error) {
          if (!(error instanceof SpotifyError) || error.code !== 'api_error' || error.status !== 403) throw error;
          playCountsErrors.set(id, error.message);
        }
        if (account.smartPlaylists.length) {
          await syncAll(provider, account.smartPlaylists, {
            patch(listId, patch) {
              Object.assign(account.smartPlaylists.find((list) => list.id === listId), patch);
              save();
            },
            log: (entry) => log(account, entry),
          }, force);
        }
        if (account.tokens) {
          if (!account.smartPlaylists.length && !account.lastError) return;
          if (account.smartPlaylists.length) account.lastRun = new Date().toISOString();
          delete account.lastError;
          save();
        }
      } catch (error) {
        rememberCooldown(id, error);
        const message = error instanceof ApiError || error instanceof SpotifyError
          ? account.tokens ? error.message : account.lastError ?? error.message
          : 'No se pudo sincronizar con Spotify.';
        if (account.lastError !== message) {
          account.lastError = message;
          log(account, { playlistName: 'Spotify', kind: 'error', message });
        }
      }
    }).finally(() => {
      if (running.get(id)?.promise === promise) running.delete(id);
    });
    running.set(id, { force, promise });
    return promise;
  }

  function startRun(account) {
    void run(account).catch(() => console.error('Unable to save Spotify sync state.'));
  }

  let stopped = false;
  const timer = startScheduler ? setInterval(() => {
    for (const account of accounts.values()) {
      if (account.tokens && !locks.has(account.user.id)) startRun(account);
    }
  }, intervalMs) : null;
  timer?.unref();

  function authorize(authorization, userId) {
    const key = /^Bearer ([\w-]{43})$/.exec(authorization ?? '')?.[1];
    const digest = key && hash(key);
    const account = digest && [...accounts.values()].find((entry) => entry.sessionHash === digest);
    if (!account || (userId !== undefined && userId !== account.user.id)) throw new ApiError(401, reconnect);
    return account;
  }

  return {
    state,
    run,
    getToken,
    authorize,
    health: () => ({
      scheduler: { running: timer !== null && !stopped, intervalMs },
      accounts: [...accounts.values()].filter((account) => account.tokens).length,
    }),
    async stop() {
      if (timer) clearInterval(timer);
      stopped = true;
      await Promise.allSettled([...locks.values(), ...refreshing.values()]);
    },
    async register(tokens) {
      if (process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_ID !== tokens.clientId) throw wrongClient();
      let verified;
      let user;
      try {
        // Spotify's token endpoint checks that the refresh token was issued to this Client ID.
        verified = await refresh(tokens);
        user = await createSpotifyProvider(async () => verified.accessToken, spotifyFetch).getUser();
      } catch (error) {
        if (error instanceof ApiError || error instanceof SpotifyError) throw error;
        throw error.status === 401 ? new ApiError(401, reconnect) : new ApiError(502, 'No se pudo verificar la cuenta de Spotify.');
      }
      if (typeof user.id !== 'string' || !user.id) throw new ApiError(502, 'Spotify no devolvió una cuenta válida.');

      const sessionKey = randomBytes(32).toString('base64url');
      const account = await exclusive(user.id, async () => {
        await refreshing.get(user.id)?.catch(() => {});
        const current = accounts.get(user.id) ?? { smartPlaylists: [], log: [], playHistory: emptyPlayHistory() };
        const clientId = current.clientId ?? current.tokens?.clientId;
        if (clientId && clientId !== tokens.clientId) throw wrongClient();
        Object.assign(current, { user, clientId: tokens.clientId, tokens: verified, sessionHash: hash(sessionKey) });
        delete current.lastError;
        delete current.lastErrorCode;
        cooldowns.delete(user.id);
        playCountsErrors.delete(user.id);
        accounts.set(user.id, current);
        providers.delete(user.id);
        save();
        return current;
      });
      if (account.smartPlaylists.length) startRun(account);
      return { ...state(account), sessionKey };
    },
    async remove(account, authorization) {
      await exclusive(account.user.id, () => {
        authorize(authorization, account.user.id);
        const { tokens, sessionHash, clientId } = account;
        if (!clientId && tokens) account.clientId = tokens.clientId;
        delete account.tokens;
        delete account.sessionHash;
        try {
          save();
        } catch (error) {
          if (tokens) account.tokens = tokens;
          account.sessionHash = sessionHash;
          if (!clientId) delete account.clientId;
          throw error;
        }
        providers.delete(account.user.id);
        playCountsErrors.delete(account.user.id);
      });
    },
    async update(account, smartPlaylists, migrate, authorization) {
      const changed = await exclusive(account.user.id, () => {
        authorize(authorization, account.user.id);
        if (!account.tokens) throw new ApiError(401, reconnect);
        if (migrate && (account.configured || account.smartPlaylists.length)) return false;
        const previous = new Map(account.smartPlaylists.map((list) => [list.id, list]));
        account.smartPlaylists = smartPlaylists.map((input) => {
          const list = { ...input };
          const old = previous.get(input.id);
          for (const field of managed) {
            delete list[field];
            if (old?.[field] !== undefined && input.targetId !== null) list[field] = old[field];
          }
          if (migrate && input.targetId) {
            list.targetId = input.targetId;
          }
          return list;
        });
        account.configured = true;
        save();
        return true;
      });
      if (changed && account.smartPlaylists.length) startRun(account);
      return { ...state(account), ...(migrate && { imported: changed }) };
    },
  };
}
