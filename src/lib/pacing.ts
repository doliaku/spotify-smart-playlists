import { retryAfterSeconds } from './errors';

const SPOTIFY_API = 'https://api.spotify.com/';
const BURST = 5;
const GAP_MS = 250;
const MAX_WAIT_SEC = 30;
const RETRIES = 2;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Spaces out Spotify requests after a short burst. A rate-limited read waits as long as Spotify
 * asks and is sent again, so a long list doesn't start over from its first page.
 */
export function pacedFetch(fetcher: typeof fetch = (...args) => fetch(...args), burst = BURST, gapMs = GAP_MS): typeof fetch {
  let due = 0;
  let blockedUntil = 0;

  async function turn() {
    const now = Date.now();
    const at = Math.max(now, due - (burst - 1) * gapMs, blockedUntil);
    due = Math.max(due, at) + gapMs;
    if (at > now) await sleep(at - now);
    // Another request may have been told to wait in the meantime.
    while (blockedUntil > Date.now()) await sleep(blockedUntil - Date.now());
  }

  return async (input, init) => {
    if (!String(input).startsWith(SPOTIFY_API)) return fetcher(input, init);
    for (let attempt = 0; ; attempt++) {
      await turn();
      const response = await fetcher(input, init);
      const header = response.status === 429 ? response.headers.get('Retry-After') : null;
      if (header === null || (init?.method ?? 'GET') !== 'GET' || attempt >= RETRIES) return response;
      const seconds = retryAfterSeconds(header);
      if (seconds > MAX_WAIT_SEC) return response;
      blockedUntil = Math.max(blockedUntil, Date.now() + seconds * 1000);
    }
  };
}

/** One queue for every provider in the tab. */
export const spotifyFetch = pacedFetch();
