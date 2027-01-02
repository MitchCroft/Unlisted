import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asPersonId } from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StateFileSizes } from './record-sizes.js';
import { LARGEST_RECORD, readStateFile } from './state-file.js';

const ZOE = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');

describe('[record-size-warning] how large a record is', () => {
  let home: string;
  let sizes: StateFileSizes;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'unlisted-sizes-'));
    sizes = new StateFileSizes({ open: () => Promise.resolve(home) });
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it('is the size of the file, up to the limit of the app and above it, and nobody has to read it', async () => {
    expect(sizes.limitBytes).toBe(LARGEST_RECORD);
    const file = join(home, 'state.json');
    writeFileSync(file, '{}');
    expect(await sizes.sizeOf(ZOE)).toBe(2);
    for (const size of [LARGEST_RECORD / 2, LARGEST_RECORD, LARGEST_RECORD + 1]) {
      truncateSync(file, size);
      expect(await sizes.sizeOf(ZOE)).toBe(size);
    }
  });

  it('comes long before the app cannot read the record', async () => {
    writeFileSync(join(home, 'state.json'), ' '.repeat(LARGEST_RECORD / 2 + 1));
    expect((await readStateFile(home))?.length).toBe(LARGEST_RECORD / 2 + 1);
  });

  it('is undefined when nothing is saved yet, or when something else is in the place of the file', async () => {
    expect(await sizes.sizeOf(ZOE)).toBeUndefined();
    const file = join(home, 'state.json');
    symlinkSync('/etc/hostname', file);
    expect(await sizes.sizeOf(ZOE)).toBeUndefined();
    rmSync(file);
    mkdirSync(file);
    expect(await sizes.sizeOf(ZOE)).toBeUndefined();
  });

  it('[failure-contract] fails without the path when the system refuses', async () => {
    const file = join(home, 'state.json');
    writeFileSync(file, '{}');
    const error: unknown = await new StateFileSizes({ open: () => Promise.resolve(file) })
      .sizeOf(ZOE)
      .catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ name: 'UpstreamError', problem: 'disk' });
    expect(String(error)).not.toContain(home);
  });
});
