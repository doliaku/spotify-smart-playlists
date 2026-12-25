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
  return JSON.parse(localStorage.getItem(TOKENS_KEY) ?? 'null');
}

export const getSession = () => getTokens()?.session ?? '';

export const logout = () => localStorage.removeItem(TOKENS_KEY);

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

async function requestTokens(
  clientId: string,
  body: Record<string, string>,
  previousRefresh = '',
  session: string = crypto.randomUUID(),
) {
  // False once the user disconnects or reconnects while a refresh is in flight.
  const superseded = () => previousRefresh !== '' && getTokens()?.refreshToken !== previousRefresh;
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, ...body }),
  });
  const data = await response.json().catch(() => ({}));
  if (superseded()) {
    const current = getTokens();
    if (!current) throw new Error('Sesión de Spotify cerrada. Vuelve a conectar.');
    return current;
  }
  if (!response.ok) {
    if (data.error === 'invalid_grant') logout();
    throw new Error(`Spotify rechazó el inicio de sesión: ${data.error_description ?? response.status}. Vuelve a conectar.`);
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
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null');
  sessionStorage.removeItem(PENDING_KEY);
  if (params.get('error')) throw new Error(`Spotify canceló la conexión (${params.get('error')}).`);
  const code = params.get('code');
  if (!pending || !code || params.get('state') !== pending.state) {
    throw new Error('La respuesta de Spotify no coincide con el pedido. Vuelve a conectar.');
  }
  await requestTokens(pending.clientId, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
    code_verifier: pending.verifier,
  });
}

let refreshing: { token: string; request: Promise<Tokens> } | null = null;

/** Fails instead of handing out the token of a different sign-in than the caller started with. */
export async function getAccessToken(forceRefresh = false, session = getSession()): Promise<string> {
  const assertSameSession = (current: Tokens) => {
    if ((current.session ?? '') !== session) throw new Error('La cuenta de Spotify cambió en otra pestaña.');
  };
  // Another tab may refresh (and rotate the refresh token), so always re-read storage.
  const tokens = getTokens();
  if (!tokens) throw new Error('Sesión de Spotify cerrada. Vuelve a conectar.');
  assertSameSession(tokens);
  if (!forceRefresh && tokens.expiresAt > Date.now() + 60_000) return tokens.accessToken;
  if (refreshing?.token !== tokens.refreshToken) {
    const request = requestTokens(
      tokens.clientId,
      { grant_type: 'refresh_token', refresh_token: tokens.refreshToken },
      tokens.refreshToken,
      session,
    ).finally(() => {
      if (refreshing?.request === request) refreshing = null;
    });
    refreshing = { token: tokens.refreshToken, request };
  }
  const refreshed = await refreshing.request;
  assertSameSession(refreshed);
  return refreshed.accessToken;
}
