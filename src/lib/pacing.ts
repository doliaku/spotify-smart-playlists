import { retryAfterSeconds } from './errors';

const SPOTIFY_API = 'https://api.spotify.com/';
const BURST = 5;
const GAP_MS = 250;
const MAX_WAIT_SEC = 30;
const MAX_BACKOFF_SEC = 10 * 60;
const RETRIES = 2;
const COOLDOWN_KEY = 'ssp.cooldown';

export interface Cooldown {
  until: number;
  /** Spotify said how long to wait; browsers aren't always allowed to read it. */
  told: boolean;
  /** Rate limits in a row without being told, to wait longer each time. */
  strikes: number;
  path: string;
  app: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The Client ID in use: a limit belongs to the Spotify app that got it. */
function currentApp(): string {
  try {
    return JSON.parse(localStorage.getItem('ssp.tokens') ?? 'null')?.clientId ?? '';
  } catch {
    return '';
  }
}

let memory: Cooldown | undefined;

/** Kept in the browser so that reloading or opening another tab doesn't ask again too soon. */
export const cooldownStore = {
  get(): Cooldown | undefined {
    try {
      const saved: Cooldown | null = JSON.parse(localStorage.getItem(COOLDOWN_KEY) ?? 'null');
      return saved?.app === currentApp() ? saved : undefined;
    } catch {
      return memory;
    }
  },
  set(cooldown: Omit<Cooldown, 'app'> | undefined) {
    memory = cooldown && { ...cooldown, app: currentApp() };
    try {
      if (memory) localStorage.setItem(COOLDOWN_KEY, JSON.stringify(memory));
      else localStorage.removeItem(COOLDOWN_KEY);
    } catch {
      // Only this page remembers it.
    }
  },
};

const limited = (seconds: number) => new Response('', { status: 429, headers: { 'Retry-After': String(seconds) } });

/**
 * Spaces out Spotify requests after a short burst and stops sending them while Spotify is limiting.
 * A read told to wait a little is sent again, so a long list doesn't start over from its first page.
 */
export function pacedFetch(
  fetcher: typeof fetch = (...args) => fetch(...args),
  burst = BURST,
  gapMs = GAP_MS,
  cooldowns: Pick<typeof cooldownStore, 'get' | 'set'> = cooldownStore,
): typeof fetch {
  let due = 0;

  /** Seconds left of a wait too long to sit through, or one Spotify didn't put a length on. */
  function refused() {
    const cooldown = cooldowns.get();
    const left = cooldown ? Math.ceil((cooldown.until - Date.now()) / 1000) : 0;
    return left > 0 && (!cooldown!.told || left > MAX_WAIT_SEC) ? left : 0;
  }

  async function turn() {
    const now = Date.now();
    const at = Math.max(now, due - (burst - 1) * gapMs, cooldowns.get()?.until ?? 0);
    due = Math.max(due, at) + gapMs;
    if (at > now) await sleep(at - now);
    // Another request may have been told to wait in the meantime.
    for (let left; !refused() && (left = (cooldowns.get()?.until ?? 0) - Date.now()) > 0;) await sleep(left);
  }

  return async (input, init) => {
    if (!String(input).startsWith(SPOTIFY_API)) return fetcher(input, init);
    for (let attempt = 0; ; attempt++) {
      if (refused()) return limited(refused());
      await turn();
      if (refused()) return limited(refused());
      const response = await fetcher(input, init);
      const previous = cooldowns.get();
      const cooling = (previous?.until ?? 0) > Date.now();
      if (response.status !== 429) {
        if (previous && !cooling) cooldowns.set(undefined);
        return response;
      }
      const header = response.headers.get('Retry-After');
      const told = header !== null;
      // Requests already on their way when the limit hit don't count again.
      const strikes = told ? 0 : (previous?.strikes ?? 0) + (cooling ? 0 : 1);
      const seconds = told ? retryAfterSeconds(header) : Math.min(30 * 2 ** (Math.max(1, strikes) - 1), MAX_BACKOFF_SEC);
      const until = Math.max(previous?.until ?? 0, Date.now() + seconds * 1000);
      cooldowns.set({ until, told, strikes, path: new URL(String(input)).pathname.replace('/v1', '') });
      if (!told) return limited(seconds);
      if ((init?.method ?? 'GET') !== 'GET' || attempt >= RETRIES || seconds > MAX_WAIT_SEC) return response;
    }
  };
}

/** One queue for every provider in the tab. */
export const spotifyFetch = pacedFetch();
