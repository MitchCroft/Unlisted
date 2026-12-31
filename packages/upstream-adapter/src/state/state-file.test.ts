import { execFileSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UpstreamError } from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DamagedStateError } from './errors.js';
import { LARGEST_RECORD, readStateFile, readWhole, stampOf } from './state-file.js';

// A job can write in the person's folder, and a restore can go wrong. So nothing in it is trusted.
describe('[read-state-defensively] the state file', () => {
  let home: string;
  let file: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'unlisted-state-file-'));
    file = join(home, 'state.json');
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  const text = async (): Promise<string | undefined> =>
    (await readStateFile(home))?.toString('utf8');

  async function refusal(): Promise<UpstreamError> {
    const error: unknown = await readStateFile(home).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    if (!(error instanceof UpstreamError)) throw new Error('Expected an UpstreamError');
    return error;
  }

  it('is given whole, or as nothing when upstream has not saved yet', async () => {
    expect(await text()).toBeUndefined();
    expect(readdirSync(home)).toEqual([]);
    writeFileSync(file, '');
    expect(await text()).toBe('');
    writeFileSync(file, 'x'.repeat(300_000));
    expect((await text())?.length).toBe(300_000);
  });

  it('is not taken for one that was never saved when only the copy of an earlier save is there', async () => {
    writeFileSync(join(home, 'state.bak'), '{}');
    expect(await refusal()).toMatchObject({ problem: 'unreadable-record' });
  });

  it.each([
    [
      'a link to another file',
      (other: string) => {
        symlinkSync(other, file);
      },
    ],
    [
      'a link to nothing',
      () => {
        symlinkSync(join(home, 'nothing'), file);
      },
    ],
    [
      'a file with a second name',
      (other: string) => {
        linkSync(other, file);
      },
    ],
    [
      'a folder',
      () => {
        mkdirSync(file);
      },
    ],
    ['a pipe, without waiting for somebody to write to it', () => execFileSync('mkfifo', [file])],
  ])('is refused when it is %s', async (_what, make) => {
    const other = join(home, 'other.json');
    writeFileSync(other, '{"requests":{}}');
    make(other);
    const error = await refusal();
    expect(error).toBeInstanceOf(DamagedStateError);
    expect(error.message).not.toContain(home);
    expect(error).not.toHaveProperty('cause');
  });

  it('is refused when it is too large, before any of it is read', async () => {
    writeFileSync(file, '');
    truncateSync(file, LARGEST_RECORD);
    expect((await readStateFile(home))?.length).toBe(LARGEST_RECORD);
    truncateSync(file, LARGEST_RECORD + 1);
    expect((await refusal()).message).toContain('too large');
  });

  it('is read as it was when upstream saves at that moment', async () => {
    writeFileSync(file, 'before');
    const read = await readDuring(() => {
      writeFileSync(join(home, 'fresh'), 'after a save');
      renameSync(join(home, 'fresh'), file);
    });
    expect(read).toBe('before');
    expect(await text()).toBe('after a save');
  });

  it.each([
    ['longer', 'before and more'],
    ['shorter', 'bef'],
    ['the same length', 'BEFORE'],
  ])('is refused when something else writes into it at that moment (%s)', async (_what, now) => {
    writeFileSync(file, 'before');
    utimesSync(file, 1, 1); // some systems give two writes at almost the same moment the same time
    const read = readDuring(() => {
      writeFileSync(file, now);
    });
    await expect(read).rejects.toThrow(DamagedStateError);
  });

  /** Reads the file, and does this once the first part was read. */
  async function readDuring(change: () => void): Promise<string> {
    const handle = await open(file);
    try {
      let changed = false;
      const read = await readWhole({
        stat: (options) => handle.stat(options),
        read: async (...args) => {
          const result = await handle.read(...args);
          if (!changed) change();
          changed = true;
          return result;
        },
      });
      return read.toString('utf8');
    } finally {
      await handle.close();
    }
  }
});

// `SendWatch` reads the record again only when this changed.
describe('[failure-contract] the stamp of the state file', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'unlisted-state-file-'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  /** As upstream does. */
  const save = (text: string): void => {
    writeFileSync(join(home, 'state.new'), text);
    renameSync(join(home, 'state.new'), join(home, 'state.json'));
  };

  it('is another one after each save, also of a record of the same length', async () => {
    save('one');
    const first = await stampOf(home);
    expect(await stampOf(home)).toBe(first);
    save('two');
    expect(await stampOf(home)).not.toBe(first);
  });

  it('is not there without a file, and says so without the path', async () => {
    const error: unknown = await stampOf(home).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ problem: 'disk' });
    expect(String(error)).not.toContain(home);
  });
});
