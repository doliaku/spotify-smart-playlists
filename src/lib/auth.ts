import type { ModeData, SmartPlaylist } from './types';

const SCOPES = [
  'user-library-read',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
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
}

export interface SpotifyState extends ModeData {
  user: { id: string; name: string };
  connected: boolean;
  canImport: boolean;
  imported?: boolean;
  syncing: boolean;
  lastRun: string | null;
  lastError: string | null;
  intervalMs: number;
}

export const redirectUri = () => `${window.location.origin}/callback`;

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const randomString = () => base64Url(crypto.getRandomValues(new Uint8Array(48)));

export function getTokens(): Tokens | Session | null {
  return JSON.parse(localStorage.getItem(TOKENS_KEY) ?? 'null');
}

export function getSession() {
  const saved = getTokens();
  return !saved ? '' : 'sessionKey' in saved ? saved.sessionKey : saved.session ?? saved.refreshToken;
}

function assertSession(expected: string) {
  const current = getSession();
  if (!current) throw new Error('Sesión de Spotify cerrada. Vuelve a conectar.');
  if (current !== expected) throw new Error('La cuenta de Spotify cambió en otra pestaña.');
}

class SessionError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(path: string, method = 'GET', body?: unknown, session?: Session): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: {
      ...(session ? { Authorization: `Bearer ${session.sessionKey}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new SessionError(data?.error ?? 'No se pudo conectar con el servidor.', response.status);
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
  const promise = register(saved, expected).finally(() => {
    if (registering?.promise === promise) registering = undefined;
  });
  registering = { expected, promise };
  return promise;
}

export async function logout() {
  const saved = getTokens();
  const expected = getSession();
  if (saved && 'sessionKey' in saved) {
    try {
      await request<void>('auth/session', 'DELETE', undefined, saved);
    } catch (error) {
      if (!(error instanceof SessionError && error.status === 401)) throw error;
    }
  }
  if (getSession() === expected) localStorage.removeItem(TOKENS_KEY);
}

async function authenticated<T>(session: Session, path: string, method?: string, body?: unknown) {
  assertSession(session.sessionKey);
  const data = await request<T>(path, method, body, session);
  assertSession(session.sessionKey);
  return data;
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
  if (!crypto.subtle) {
    throw new Error('Spotify requiere HTTPS o http://127.0.0.1 para iniciar sesión.');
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
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`Spotify rechazó el inicio de sesión: ${data.error_description ?? response.status}. Vuelve a conectar.`);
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
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null');
  sessionStorage.removeItem(PENDING_KEY);
  if (params.get('error')) throw new Error(`Spotify canceló la conexión (${params.get('error')}).`);
  const code = params.get('code');
  if (!pending || !code || params.get('state') !== pending.state) {
    throw new Error('La respuesta de Spotify no coincide con el pedido. Vuelve a conectar.');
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
