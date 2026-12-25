import { expiredSession, rateLimited, retryAfterSeconds, SpotifyError, spotifyNetworkError } from './errors';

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

export const redirectUri = () => `${window.location.origin}/callback`;

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const randomString = () => base64Url(crypto.getRandomValues(new Uint8Array(48)));

export function getTokens(): Tokens | null {
  try {
    return JSON.parse(localStorage.getItem(TOKENS_KEY) ?? 'null');
  } catch {
    return null;
  }
}

export const getSession = () => getTokens()?.session ?? '';

export const clearTokens = () => localStorage.removeItem(TOKENS_KEY);

export const isValidClientId = (id: string): boolean => /^[0-9a-f]{32}$/i.test(id.trim());
export const invalidClientIdMessage =
  'Un Client ID de Spotify tiene 32 caracteres hexadecimales (0–9, a–f). Copialo desde el Spotify Developer Dashboard.';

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

async function requestTokens(
  clientId: string,
  body: Record<string, string>,
  previousRefresh = '',
  session: string = crypto.randomUUID(),
) {
  // False once the user disconnects or reconnects while a refresh is in flight.
  const superseded = () => body.grant_type === 'refresh_token' &&
    (getSession() !== session || getTokens()?.refreshToken !== previousRefresh);
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, ...body }),
  }).catch(() => { throw spotifyNetworkError(); });
  const data = await response.json().catch(() => ({}));
  if (superseded()) {
    const current = getTokens();
    if (!current) throw expiredSession();
    return current;
  }
  if (!response.ok) {
    if (data?.error === 'invalid_client') {
      if (body.grant_type === 'refresh_token') clearTokens();
      throw new SpotifyError('invalid_client', 'El Client ID no fue reconocido por Spotify. Revisalo en tu Spotify Developer Dashboard y volvé a intentar.', undefined, response.status);
    }
    if (body.grant_type === 'refresh_token' && (data?.error === 'invalid_grant' || [400, 401].includes(response.status))) {
      clearTokens();
      throw expiredSession(response.status);
    }
    if (response.status === 429) {
      const seconds = retryAfterSeconds(response.headers.get('Retry-After'));
      if (body.grant_type === 'refresh_token') throw rateLimited(seconds);
      throw new SpotifyError('rate_limited', `Spotify limitó las solicitudes. Esperá ${seconds} s y volvé a conectar.`, seconds, 429);
    }
    throw new SpotifyError('api_error', `Spotify rechazó la solicitud de sesión (${response.status}). Volvé a intentar.`, undefined, response.status);
  }
  if (!data?.access_token || !Number.isFinite(data.expires_in) || !(data.refresh_token ?? previousRefresh)) {
    throw new SpotifyError('api_error', 'Spotify devolvió una sesión incompleta. Volvé a intentar.');
  }
  const tokens: Tokens = {
    clientId,
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? previousRefresh,
    expiresAt: Date.now() + data.expires_in * 1000,
    session,
  };
  localStorage.setItem(TOKENS_KEY, JSON.stringify(tokens));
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
  await requestTokens(pending.clientId, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
    code_verifier: pending.verifier,
  });
}

let refreshing: { session: string; token: string; request: Promise<Tokens> } | null = null;

/** Fails instead of handing out the token of a different sign-in than the caller started with. */
export async function getAccessToken(forceRefresh = false, session = getSession()): Promise<string> {
  const assertSameSession = (current: Tokens) => {
    if ((current.session ?? '') !== session) {
      throw new SpotifyError('auth_expired', 'La cuenta de Spotify cambió en otra pestaña.');
    }
  };
  // Another tab may refresh (and rotate the refresh token), so always re-read storage.
  const tokens = getTokens();
  if (!tokens) throw expiredSession();
  assertSameSession(tokens);
  if (!forceRefresh && tokens.expiresAt > Date.now() + 60_000) return tokens.accessToken;
  if (refreshing?.session !== session || refreshing.token !== tokens.refreshToken) {
    const request = requestTokens(
      tokens.clientId,
      { grant_type: 'refresh_token', refresh_token: tokens.refreshToken },
      tokens.refreshToken,
      session,
    ).finally(() => {
      if (refreshing?.request === request) refreshing = null;
    });
    refreshing = { session, token: tokens.refreshToken, request };
  }
  const refreshed = await refreshing.request;
  assertSameSession(refreshed);
  return refreshed.accessToken;
}
