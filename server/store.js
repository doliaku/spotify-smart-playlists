import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export function openStore(dataDir = process.env.DATA_DIR || path.join(homedir(), '.local', 'share', 'spotify-smart-playlists')) {
  const file = path.join(dataDir, 'state.json');
  let entries = [];
  try {
    entries = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const accounts = new Map(entries.map((account) => [account.user.id, account]));
  return {
    accounts,
    save() {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const temporary = `${file}.tmp`;
      writeFileSync(temporary, JSON.stringify([...accounts.values()]), { mode: 0o600 });
      renameSync(temporary, file);
    },
  };
}
