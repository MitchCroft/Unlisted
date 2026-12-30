import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { trySaving } from './send-room.js';

describe('[failure-contract] what is written to make sure of room', () => {
  it('is twice the record and a megabyte for what comes to it, for the owner alone', async () => {
    const home = mkdtempSync(join(tmpdir(), 'unlisted-room-'));
    onTestFinished(() => {
      rmSync(home, { recursive: true });
    });
    const record = JSON.stringify({ marker: 'x'.repeat(100_000) });
    writeFileSync(join(home, 'state.json'), record);

    const written: { name: string; mode: number; size: number; holdsRecord: boolean }[] = [];
    await trySaving(home, async (path) => {
      if (readdirSync(home).includes(basename(path))) {
        const { mode, size } = statSync(path);
        const holdsRecord = readFileSync(path, 'utf8').startsWith(record);
        written.push({ name: basename(path), mode: mode & 0o777, size, holdsRecord });
      }
      await rm(path, { force: true });
    });
    expect(written).toEqual(
      ['.unlisted-room-1', '.unlisted-room-2'].map((name) => ({
        name,
        mode: 0o600,
        size: record.length + 1024 * 1024,
        holdsRecord: true,
      })),
    );
    // Both are there at the same time, and none is left.
    expect(readdirSync(home)).toEqual(['state.json']);
  });
});
