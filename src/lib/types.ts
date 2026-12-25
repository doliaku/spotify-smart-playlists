export interface Track {
  id: string;
  uri: string;
  title: string;
  artists: string[];
  album: string;
  year: number | null;
  durationMs: number;
  /** 0-100. Only the demo catalog has it: Spotify's Personal tier does not return it. */
  popularity: number | null;
  playCount?: number;
  albumImageUrl?: string;
  /** ISO date the track was added to the list it was read from. */
  addedAt?: string | null;
  /** Same order as `artists`. */
  artistIds?: string[];
  genres?: string[];
  /** The "top tracks" periods the track belongs to. */
  topRanges?: TopRange[];
}

export type TextField = 'artist' | 'genre' | 'title' | 'album';
export type TopRange = 'short_term' | 'medium_term' | 'long_term';
export type NumberField = 'year' | 'duration' | 'popularity' | 'playCount';
export type TextOp = 'contains' | 'notContains' | 'is' | 'isNot' | 'startsWith' | 'endsWith';
export type NumberOp = 'equals' | 'isNot' | 'before' | 'after' | 'between';
export type DateOp = NumberOp | 'inLast' | 'notInLast';

export interface Rule {
  id: string;
  field: TextField | NumberField | 'added' | 'topTracks';
  op: TextOp | DateOp;
  value: string;
  value2?: string;
}

export interface RuleGroup {
  id: string;
  match: 'all' | 'any';
  rules: RuleNode[];
}

export type RuleNode = Rule | RuleGroup;

export type SortKey =
  | 'source'
  | 'yearAsc'
  | 'yearDesc'
  | 'addedDesc'
  | 'addedAsc'
  | 'title'
  | 'artist'
  | 'album'
  | 'popularity'
  | 'playCountDesc'
  | 'playCountAsc'
  | 'duration'
  | 'durationDesc'
  | 'random';

export type LimitUnit = 'tracks' | 'minutes' | 'hours';

export interface Criteria {
  match: 'all' | 'any';
  rules: RuleNode[];
  sort: SortKey;
  limit: number | null;
  /** Tracks when absent. */
  limitUnit?: LimitUnit;
}

export const LIKED_ID = 'liked';

export interface SmartPlaylist extends Criteria {
  id: string;
  name: string;
  sourceId: string;
  targetId?: string;
  lastSync?: string;
  trackCount?: number;
  error?: string;
}

export interface PlaylistInfo {
  id: string;
  name: string;
  total: number;
  snapshotId?: string;
}

export interface LogEntry {
  id: string;
  at: string;
  playlistName: string;
  kind: 'created' | 'updated' | 'error';
  message: string;
}

export interface ModeData {
  smartPlaylists: SmartPlaylist[];
  log: LogEntry[];
}

export interface WritePlan {
  strategy: 'none' | 'incremental' | 'replace';
  added: string[];
  removed: string[];
}

export interface MusicProvider {
  /** Includes the user's liked songs under LIKED_ID. */
  listPlaylists(): Promise<PlaylistInfo[]>;
  getTracks(playlistId: string, force?: boolean): Promise<Track[]>;
  /** Entries the last getTracks left out (local files, episodes, unavailable items). */
  otherItems?(playlistId: string): number;
  /** Adds the data some rules need and that doesn't come with the tracks. */
  enrich?(tracks: Track[], rules: RuleNode[], sort?: SortKey): Promise<Track[]>;
  /** Set while Spotify won't list the playlists, so `listPlaylists` may be missing some. */
  playlistLimit?(): Error | undefined;
  withGenres?(tracks: Track[], onProgress?: (tracks: Track[]) => void): Promise<Track[]>;
  withPlayCounts?(tracks: Track[]): Promise<Track[]>;
  createPlaylist(name: string): Promise<PlaylistInfo>;
  renamePlaylist(id: string, name: string): Promise<void>;
  writePlaylist(id: string, plan: WritePlan, desired: Track[]): Promise<void>;
  artistImage?(artistId: string): Promise<string | undefined>;
  /** `jpeg` is the image in Base64, without the data URL prefix. */
  uploadCover?(id: string, jpeg: string): Promise<void>;
}
