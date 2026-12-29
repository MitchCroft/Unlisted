import { constants, type BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { UpstreamError } from '@unlisted/core';
import { DamagedStateError } from './errors.js';

/**
 * Eight times the largest record measured (2.0 MB), and about three times what a letter, a form text
 * and a follow-up for each of the 1,023 brokers would take. Parsing a file is slow and takes much
 * memory when it is made for that: up to 2 seconds and 460 MB at this size, and all of it at more.
 */
export const LARGEST_RECORD = 16 * 1024 * 1024;

/**
 * The bytes of the `state.json` in one person's folder, or undefined when upstream has saved nothing
 * there. A job can write in the folder, so what is there is not trusted: like upstream, this takes
 * only an ordinary file that has no other name, and it follows no link and waits for no pipe.
 *
 * Upstream saves by putting a new file in place of the old one, so this needs no lock: it reads
 * either the old record or the new one, whole.
 */
export async function readStateFile(home: string): Promise<Buffer | undefined> {
  const file = join(home, 'state.json');
  const copy = join(home, 'state.bak');
  // Upstream keeps the copy from its second save on, and never takes the record away. The second try
  // is for a job that made both files in between.
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const handle = await unlessMissing(open(file, HOW));
    if (handle !== undefined) {
      try {
        return await readWhole(handle);
      } catch (error) {
        throw withoutPath(error);
      } finally {
        await handle.close();
      }
    }
    if ((await unlessMissing(lstat(copy))) === undefined) return undefined;
  }
  throw new DamagedStateError('it is gone, and only the copy of an earlier save is there');
}

const HOW = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** What `readWhole` needs of an open file. */
export interface OpenFile {
  stat(options: { bigint: true }): Promise<BigIntStats>;
  read(
    into: Buffer,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ readonly bytesRead: number }>;
}

/** Reads an open file from its start, and refuses it if something writes into it meanwhile. */
export async function readWhole(file: OpenFile): Promise<Buffer> {
  const before = await file.stat({ bigint: true });
  if (before.isDirectory()) throw new DamagedStateError('it is a folder (EISDIR)');
  if (!before.isFile()) throw new DamagedStateError('it is not an ordinary file');
  if (before.nlink > 1n) throw new DamagedStateError('it also has another name');
  if (before.size > LARGEST_RECORD) throw new DamagedStateError('it is too large');

  const size = Number(before.size);
  const bytes = Buffer.alloc(size + 1);
  let length = 0;
  for (;;) {
    const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
    length += bytesRead;
    if (bytesRead === 0 || length === bytes.length) break;
  }
  const after = await file.stat({ bigint: true });
  if (length !== size || after.size !== before.size || after.mtimeNs !== before.mtimeNs) {
    throw new DamagedStateError('something wrote into it while it was read');
  }
  return bytes.subarray(0, size);
}

/** Undefined when there is no such file. */
async function unlessMissing<T>(found: Promise<T>): Promise<T | undefined> {
  try {
    return await found;
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined;
    throw withoutPath(error);
  }
}

/** The system's own errors repeat the path, which holds the person's id. */
function withoutPath(error: unknown): unknown {
  const code = codeOf(error);
  if (code === undefined) return error;
  if (code === 'ELOOP') return new DamagedStateError('it is a link');
  return new UpstreamError(
    'disk',
    `The upstream state file cannot be read: the system says ${code}`,
  );
}

const codeOf = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
