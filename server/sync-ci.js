import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshSpotifyTokens } from '../src/lib/auth';
import { emptyPlayHistory, normalizePlayHistory } from '../src/lib/plays';
import { createSpotifyProvider, SpotifyError } from '../src/lib/spotify';
import { syncAll } from '../src/lib/sync';
import { isList } from './playlist-definition.js';

class ConfigurationError extends Error {}

export async function runSync({
  env = process.env, read = readFile, write = writeFile, fetcher = fetch, log = console.log,
} = {}) {
  const { SPOTIFY_CLIENT_ID: clientId, SPOTIFY_REFRESH_TOKEN: refreshToken, SMART_PLAYLISTS_FILE: file } = env;
  let lists;
  try {
    lists = JSON.parse(await read(file || 'smart-playlists.json', 'utf8'));
  } catch {
    throw new ConfigurationError('Could not read the rules file as JSON.');
  }
  if (!Array.isArray(lists) || !lists.every(isList)) {
    throw new ConfigurationError('The rules file must contain an array of smart playlist definitions.');
  }
  if (!lists.length && (!clientId?.trim() || !refreshToken?.trim())) {
    log('No smart playlists configured; nothing to sync.');
    return;
  }
  if (lists.some((list) => !list.targetId || list.sourceId === list.targetId) ||
    new Set(lists.map((list) => list.targetId)).size !== lists.length ||
    new Set(lists.map((list) => list.id)).size !== lists.length) {
    throw new ConfigurationError('Sync in the web app and export again. Scheduled rules need unique playlist IDs and distinct, existing targets.');
  }
  if (!clientId?.trim() || !refreshToken?.trim()) {
    throw new ConfigurationError('Set the SPOTIFY_CLIENT_ID and SPOTIFY_REFRESH_TOKEN Actions secrets.');
  }

  const playCountsFile = env.PLAY_COUNTS_FILE || 'play-counts.json';
  let playHistory;
  try {
    playHistory = normalizePlayHistory(JSON.parse(await read(playCountsFile, 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new ConfigurationError('Could not read the play counts file as JSON.');
    playHistory = emptyPlayHistory();
  }
  const original = playHistory;
  const spotifyFetch = (url, init) => fetcher(url, { ...init, signal: AbortSignal.timeout(20_000) });
  let tokens;
  const provider = createSpotifyProvider(async (force, rejectedToken) => {
    if (!tokens || tokens.expiresAt <= Date.now() + 60_000 || (force && tokens.accessToken === rejectedToken)) {
      tokens = await refreshSpotifyTokens(clientId, tokens?.refreshToken ?? refreshToken, spotifyFetch);
    }
    return tokens.accessToken;
  }, spotifyFetch, undefined, undefined, {
    get: () => playHistory,
    save: (history) => { playHistory = history; },
  });
  const user = await provider.getUser();
  if (typeof user.id !== 'string' || !user.id) {
    throw new ConfigurationError('Spotify did not return a valid account ID.');
  }
  if (playHistory.userId && playHistory.userId !== user.id) {
    playHistory = { ...emptyPlayHistory(), userId: user.id };
  } else if (!playHistory.userId && (Object.keys(playHistory.counts).length || playHistory.seen.length)) {
    playHistory = { ...playHistory, userId: user.id };
  }
  try {
    await provider.recordRecentlyPlayed();
  } catch (error) {
    if (!(error instanceof SpotifyError) || error.code !== 'api_error' || error.status !== 403) throw error;
    log(error.message);
  }
  if (playHistory !== original) await write(playCountsFile, `${JSON.stringify({ ...playHistory, userId: user.id })}\n`, 'utf8');
  if (!lists.length) {
    log('No smart playlists configured; nothing to sync.');
    return;
  }
  const failed = new Set();
  let changed = 0;
  for (const list of lists) delete list.error;
  await syncAll(provider, lists, {
    patch(id, patch) {
      if (patch.error) failed.add(id);
    },
    log(entry) {
      if (entry.kind === 'updated') changed++;
    },
  });
  log(`Synced ${lists.length - failed.size}/${lists.length} smart playlists (${changed} track lists updated; ${failed.size} failed).`);
  if (failed.size) {
    throw new ConfigurationError('Check that the sources and targets are available to the authorized Spotify account, then test the rules in the web app.');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runSync().catch((error) => {
    if (error instanceof ConfigurationError) console.error(error.message);
    else if (error instanceof SpotifyError) {
      console.error(`Spotify sync failed (${error.code}${error.status ? `, HTTP ${error.status}` : ''}).`);
    } else console.error('Smart playlist sync failed.');
    process.exitCode = 1;
  });
}
