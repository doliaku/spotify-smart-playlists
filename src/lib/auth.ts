import { expiredSession, rateLimited, rejectedClient, retryAfterSeconds, SpotifyError, spotifyNetworkError } from './errors';

import type { ModeData, SmartPlaylist } from './types';

const SCOPES = [
  'user-library-read',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
  'user-top-read',
].join(' ');

const TOKENS_KEY = 'ssp.tokens';
const PENDING_KEY = 'ssp.pkce';

interface Tokens {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Identifies one sign-in; kept across refreshes. */
  session?: string;
}

interface Session {
  userId: string;
  sessionKey: string;
  rejected?: true;
}

export interface SpotifyState extends ModeData {
  user: { id: string; name: string };
  connected: boolean;
  canImport: boolean;
  imported?: boolean;
  syncing: boolean;
  lastRun: string | null;
  lastError: string | null;
  lastErrorCode?: 'invalid_client' | 'auth_expired';
  retryAfterSec?: number;
  intervalMs: number;
}

export const redirectUri = () => `${window.location.origin}/callback`;

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const randomString = () => base64Url(crypto.getRandomValues(new Uint8Array(48)));

function readTokens(): Tokens | Session | null {
  try {
    const saved = JSON.parse(localStorage.getItem(TOKENS_KEY) ?? 'null');
    return saved && typeof saved === 'object' ? saved : null;
  } catch {
    return null;
  }
}

export function getTokens(): Tokens | Session | null {
  const saved = readTokens();
  return saved && 'sessionKey' in saved && saved.rejected ? null : saved;
}

export const hasSession = () => Boolean(getSession());

export function hasRejectedSession() {
  const saved = readTokens();
  return Boolean(saved && 'sessionKey' in saved && saved.rejected);
}

export function getSession() {
  const saved = getTokens();
  return !saved ? '' : 'sessionKey' in saved ? saved.sessionKey : saved.session ?? saved.refreshToken;
}

export function clearTokens() {
  const saved = readTokens();
  if (saved && 'sessionKey' in saved) {
    localStorage.setItem(TOKENS_KEY, JSON.stringify({ ...saved, rejected: true }));
  } else {
    localStorage.removeItem(TOKENS_KEY);
  }
}

export const isValidClientId = (id: string): boolean => /^[0-9a-f]{32}$/i.test(id.trim());
export const invalidClientIdMessage =
  'Un Client ID de Spotify tiene 32 caracteres hexadecimales (0–9, a–f). Copialo desde el Spotify Developer Dashboard.';
function assertSession(expected: string) {
  const current = getSession();
  if (!current) throw expiredSession();
  if (current !== expected) throw new SpotifyError('auth_expired', 'La cuenta de Spotify cambió en otra pestaña.');
}

async function request<T>(path: string, method = 'GET', body?: unknown, session?: Session): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: {
      ...(session ? { Authorization: `Bearer ${session.sessionKey}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => { throw spotifyNetworkError(); });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    if (data?.code === 'invalid_client') {
      throw new SpotifyError('invalid_client', data.error ?? rejectedClient().message, undefined, response.status);
    }
    if (response.status === 401) throw expiredSession(response.status);
    if (response.status === 429) throw rateLimited(retryAfterSeconds(response.headers.get('Retry-After')));
    if (data?.code === 'network') throw spotifyNetworkError();
    throw new SpotifyError('api_error', data?.error ?? 'No se pudo conectar con el servidor.', undefined, response.status);
  }
  return data;
}

async function register(tokens: Tokens, expected: string): Promise<Session> {
  const { user, sessionKey } = await request<SpotifyState & { sessionKey: string }>('auth/session', 'POST', tokens);
  const session = { userId: user.id, sessionKey };
  if (getSession() !== expected) {
    await request<void>('auth/session', 'DELETE', undefined, session).catch(() => {});
    assertSession(expected);
  }
  localStorage.setItem(TOKENS_KEY, JSON.stringify(session));
  return session;
}

let registering: { expected: string; promise: Promise<Session> } | undefined;

async function ensureSession(expected: string) {
  assertSession(expected);
  const saved = getTokens()!;
  if ('sessionKey' in saved) return saved;
  if (registering?.expected === expected) return registering.promise;
  const promise = register(saved, expected).catch((error: unknown) => {
    clearRejectedSession(expected, error);
    throw error;
  }).finally(() => {
    if (registering?.promise === promise) registering = undefined;
  });
  registering = { expected, promise };
  return promise;
}

export async function logout() {
  const saved = readTokens();
  const expected = getSession();
  if (saved && 'sessionKey' in saved) {
    try {
      await request<void>('auth/session', 'DELETE', undefined, saved);
    } catch (error) {
      if (!(error instanceof SpotifyError && error.status === 401)) throw error;
    }
    const current = readTokens();
    if (current && 'sessionKey' in current && current.sessionKey === saved.sessionKey) {
      localStorage.removeItem(TOKENS_KEY);
    }
    return;
  }
  if (getSession() === expected) localStorage.removeItem(TOKENS_KEY);
}

async function authenticated<T>(session: Session, path: string, method?: string, body?: unknown) {
  assertSession(session.sessionKey);
  const data = await request<T>(path, method, body, session).catch((error: unknown) => {
    clearRejectedSession(session.sessionKey, error);
    throw error;
  });
  assertSession(session.sessionKey);
  return data;
}

function clearRejectedSession(expected: string, error: unknown) {
  if (getSession() === expected && error instanceof SpotifyError &&
    (error.code === 'invalid_client' || error.code === 'auth_expired')) clearTokens();
}

export const connectSpotify = async (expected: string) => (await ensureSession(expected)).sessionKey;

export const getSpotifyState = async (expected: string) =>
  authenticated<SpotifyState>(await ensureSession(expected), 'state');

export type SpotifyDefinition = SmartPlaylist | (Omit<SmartPlaylist, 'targetId'> & { targetId: null });

export const updateSpotifyLists = async (expected: string, smartPlaylists: SpotifyDefinition[], migrate = false) =>
  authenticated<SpotifyState>(await ensureSession(expected), 'smart-playlists', 'PUT', { smartPlaylists, migrate });

export const syncSpotifyLists = async (expected: string, force: boolean) =>
  authenticated<SpotifyState>(await ensureSession(expected), 'sync', 'POST', { force });

export async function startLogin(clientId: string) {
  if (!isValidClientId(clientId)) throw new SpotifyError('invalid_client', invalidClientIdMessage);
  clientId = clientId.trim();
  if (!crypto.subtle) {
    throw new SpotifyError('api_error', 'Spotify requiere HTTPS o http://127.0.0.1 para iniciar sesión.');
  }
  const verifier = randomString();
  const state = randomString();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ clientId, verifier, state }));
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri(),
    scope: SCOPES,
    state,
    code_challenge_method: 'S256',
    code_challenge: base64Url(new Uint8Array(digest)),
  });
  window.location.assign(`https://accounts.spotify.com/authorize?${params}`);
}

async function requestTokens(clientId: string, body: Record<string, string>) {
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, ...body }),
  }).catch(() => { throw spotifyNetworkError(); });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (data?.error === 'invalid_client') {
      throw rejectedClient(response.status);
    }
    if (response.status === 429) {
      const seconds = retryAfterSeconds(response.headers.get('Retry-After'));
      throw new SpotifyError('rate_limited', `Spotify limitó las solicitudes. Esperá ${seconds} s y volvé a conectar.`, seconds, 429);
    }
    throw new SpotifyError('api_error', `Spotify rechazó la solicitud de sesión (${response.status}). Volvé a intentar.`, undefined, response.status);
  }
  if (!data?.access_token || !Number.isFinite(data.expires_in) || !data.refresh_token) {
    throw new SpotifyError('api_error', 'Spotify devolvió una sesión incompleta. Volvé a intentar.');
  }
  const tokens: Tokens = {
    clientId,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  return tokens;
}

export async function completeLogin(search: string) {
  const params = new URLSearchParams(search);
  const stored = sessionStorage.getItem(PENDING_KEY);
  sessionStorage.removeItem(PENDING_KEY);
  const error = params.get('error');
  if (error === 'access_denied') {
    throw new SpotifyError('auth_cancelled', 'Cancelaste el inicio de sesión en Spotify. Podés volver a intentarlo cuando quieras.');
  }
  if (error) {
    throw new SpotifyError('auth_cancelled', `Spotify no pudo completar la conexión (${error}). Podés volver a intentarlo.`);
  }
  let pending: { clientId: string; state: string; verifier: string } | null = null;
  try {
    pending = JSON.parse(stored ?? 'null');
  } catch {
    // Treat corrupt login data as an expired attempt.
  }
  const code = params.get('code');
  if (!pending?.state || !pending.verifier || !code || params.get('state') !== pending.state) {
    throw new SpotifyError('auth_state_mismatch', 'La sesión de inicio de sesión venció o no coincide. Intentá conectar de nuevo.');
  }
  const expected = getSession();
  const tokens = await requestTokens(pending.clientId, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
    code_verifier: pending.verifier,
  });
  await register(tokens, expected);
}

let lastToken: { sessionKey: string; accessToken: string; expiresAt: number } | undefined;
let requesting: { sessionKey: string; promise: Promise<string> } | undefined;

export async function getAccessToken(forceRefresh = false, expected = getSession(), rejectedToken?: string): Promise<string> {
  const session = await ensureSession(expected);
  assertSession(session.sessionKey);
  if (requesting?.sessionKey === session.sessionKey) {
    const accessToken = await requesting.promise;
    assertSession(session.sessionKey);
    if (!forceRefresh || accessToken !== rejectedToken) return accessToken;
  }
  if (lastToken?.sessionKey === session.sessionKey && lastToken.expiresAt > Date.now() + 60_000 &&
    (!forceRefresh || (rejectedToken && rejectedToken !== lastToken.accessToken))) return lastToken.accessToken;
  const promise = authenticated<{ accessToken: string; expiresAt: number }>(
    session, `auth/token${forceRefresh ? '?force=1' : ''}`,
  ).then((token) => {
    lastToken = { ...token, sessionKey: session.sessionKey };
    return token.accessToken;
  }).finally(() => {
    if (requesting?.promise === promise) requesting = undefined;
  });
  requesting = { promise, sessionKey: session.sessionKey };
  return promise;
}
