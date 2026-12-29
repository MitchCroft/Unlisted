import { open, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** What one call can add to the record: a few lines for each letter. */
const MORE = 1024 * 1024;

/** Upstream writes the new record and a copy of the old one at the same time, beside both. */
const FILES = ['.unlisted-room-1', '.unlisted-room-2'] as const;

/**
 * Makes sure that upstream can save its record. It saves only after the mail server took a letter. If
 * that fails, the letter still waits, and goes again with every further send
 * (docs/research/upstream-findings.md, section 5).
 *
 * This writes real files, because a full quota or a read-only disk does not show in the free space.
 * They hold the record itself, so they take the room that upstream's will take, also on a disk that
 * packs files. Throws the system's own error, which repeats the path.
 */
export async function trySaving(home: string): Promise<void> {
  const record = await readFile(join(home, 'state.json'));
  const files = FILES.map((name) => join(home, name));
  try {
    // One can be left of an app that was killed.
    await removeAll(files);
    for (const path of files) {
      const file = await open(path, 'wx', 0o600);
      try {
        await file.writeFile(record);
        await file.writeFile(Buffer.alloc(MORE, record));
        await file.sync();
      } finally {
        await file.close();
      }
    }
  } finally {
    await removeAll(files);
  }
}

async function removeAll(files: readonly string[]): Promise<void> {
  for (const path of files) await rm(path, { force: true });
}
