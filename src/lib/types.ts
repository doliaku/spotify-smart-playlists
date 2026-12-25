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
}

export type TextField = 'artist' | 'title' | 'album';
export type NumberField = 'year' | 'duration' | 'popularity';
export type TextOp = 'contains' | 'notContains' | 'is' | 'isNot' | 'startsWith';
export type NumberOp = 'equals' | 'before' | 'after' | 'between';

export interface Rule {
  id: string;
  field: TextField | NumberField;
  op: TextOp | NumberOp;
  value: string;
  value2?: string;
}

export type SortKey = 'source' | 'yearAsc' | 'yearDesc' | 'title' | 'artist' | 'popularity' | 'duration';

export interface Criteria {
  match: 'all' | 'any';
  rules: Rule[];
  sort: SortKey;
  limit: number | null;
}

export const LIKED_ID = 'liked';

export interface SmartPlaylist extends Criteria {
  id: string;
  name: string;
  sourceId: string;
  targetId?: string;
  syncedName?: string;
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
  createPlaylist(name: string): Promise<PlaylistInfo>;
  renamePlaylist(id: string, name: string): Promise<void>;
  writePlaylist(id: string, plan: WritePlan, desired: Track[]): Promise<void>;
}
