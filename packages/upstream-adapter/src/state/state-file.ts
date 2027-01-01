import { constants, type BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { UpstreamError } from '@unlisted/core';
import { DamagedStateError } from './errors.js';

/** The name of upstream's record in a person's folder. */
export const STATE_FILE = 'state.json';
/** The record that upstream replaced last. With each save, it writes this one first. */
export const REPLACED_FILE = 'state.bak';

/**
 * A record with a request for each of the 743 brokers on the list that a person can write to, all of
 * them answered, has 2.1 MB. Upstream asks each broker again after half a year, which adds up to
 * 1.8 MB. So this leaves room for about eight years of the most that a person can do. Mail can fill it
 * sooner: upstream keeps the Message-ID of each mail it reads, whole.
 */
export const LARGEST_RECORD = 32 * 1024 * 1024;

/**
 * How many records, lists and fields a record can have: `{`, `[` and `:` outside its texts. They take
 * far more time and memory than their bytes. A real record as large as the limit above has about half
 * as many. Commas do not count, because a list gets longer with each mail, and no mail may lead to a
 * record that is refused here.
 */
export const MOST_PARTS = 500_000;

/**
 * The bytes of the `state.json` in one person's folder, or undefined when upstream has saved nothing
 * there. A job can write in the folder, so what is there is not trusted: like upstream, this takes
 * only an ordinary file that has no other name, and it follows no link and waits for no pipe.
 *
 * Upstream saves by putting a new file in place of the old one, so this needs no lock: it reads
 * either the old record or the new one, whole.
 */
export async function readStateFile(home: string): Promise<Buffer | undefined> {
  const file = join(home, STATE_FILE);
  const copy = join(home, REPLACED_FILE);
  // Upstream keeps the copy from its second save on, and never takes the record away. The second try
  // is for a job that made both files in between.
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const bytes = await readRecordFile(file);
    if (bytes !== undefined) return bytes;
    if ((await unlessMissing(lstat(copy))) === undefined) return undefined;
  }
  throw new DamagedStateError('it is gone, and only the copy of an earlier save is there');
}

/** The bytes of one such file, wherever it is, or undefined when there is none. */
export async function readRecordFile(file: string): Promise<Buffer | undefined> {
  const handle = await unlessMissing(open(file, HOW));
  if (handle === undefined) return undefined;
  try {
    return notCrowded(await readWhole(handle));
  } catch (error) {
    throw withoutPath(error);
  } finally {
    await handle.close();
  }
}

/**
 * Another one after every save of upstream, for whoever looks often and wants to read only what is new. A
 * save puts a new file in place of the old one. Fails when there is no file.
 */
export async function stampOf(home: string): Promise<string> {
  try {
    const { ino, size, mtimeNs, ctimeNs } = await lstat(join(home, STATE_FILE), { bigint: true });
    return [ino, size, mtimeNs, ctimeNs].join(' ');
  } catch (error) {
    throw withoutPath(error);
  }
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

const [QUOTE, BACKSLASH, COLON, BRACKET, BRACE] = Buffer.from('"\\:[{');

/** Counts nothing inside a text: whoever writes a mail decides what some of them hold. */
function notCrowded(bytes: Buffer): Buffer {
  let parts = 0;
  let inText = false;
  for (let at = 0; at < bytes.length; at += 1) {
    const byte = bytes[at];
    if (byte === QUOTE) inText = !inText;
    else if (inText) at += byte === BACKSLASH ? 1 : 0;
    else if (byte === COLON || byte === BRACKET || byte === BRACE) parts += 1;
  }
  if (parts > MOST_PARTS) throw new DamagedStateError('it has too many parts');
  return bytes;
}

/** Undefined when there is no such file. */
export async function unlessMissing<T>(found: Promise<T>): Promise<T | undefined> {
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

/** The system's own code for an error, such as `ENOENT`. Its text repeats the path. */
export const codeOf = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
