import { crc32, inflateRawSync } from 'node:zlib';

/** The files in a wheel, by path. */
export type WheelFiles = ReadonlyMap<string, Buffer>;

const END_SIGNATURE = 0x06054b50;
const DIRECTORY_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_LENGTH = 22;
const DIRECTORY_LENGTH = 46;
/** The zip version every upstream wheel asks for. */
const ZIP_VERSION = 20;
/** Upstream's wheels unpack to about 2 MB. */
const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;

/**
 * Reads a wheel, which is a zip archive, without writing anything to disk or running any of it.
 *
 * A zip archive can be built so that two programs see different files in it, and a file seen
 * differently from pip could hide a code change. So this accepts only the plain form that upstream's
 * wheels have, in which every byte has one meaning: the entries, one after the other from the first
 * byte; then the list of files, in the same order; then the end record. Comments, extra fields,
 * flags, gaps and any disagreement between two places that say the same thing are refused.
 */
export function readWheel(archive: Buffer): WheelFiles {
  try {
    return readArchive(archive);
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot read the wheel: ${problem}`, { cause: error });
  }
}

function readArchive(archive: Buffer): WheelFiles {
  const { count, start, end } = readEnd(archive);
  const files = new Map<string, Buffer>();
  const seen = new Set<string>();
  let position = start;
  let entryStart = 0;
  let unpacked = 0;

  for (let index = 0; index < count; index += 1) {
    const entry = readListing(archive, position);
    // Compared without case, because some disks would write both to the same file.
    const key = entry.path.toLowerCase();
    if (seen.has(key)) throw new Error(`it holds ${entry.path} more than once`);
    seen.add(key);
    unpacked += entry.size;
    if (unpacked > MAX_UNPACKED_BYTES) throw new Error('it is too large when unpacked');

    if (entry.offset !== entryStart) throw new Error(`${entry.path} is not where it should be`);
    const { content, next } = readEntry(archive, entry);
    files.set(entry.path, content);
    entryStart = next;
    position = entry.next;
  }
  if (position !== end) throw new Error('its list of files does not end where it should');
  if (entryStart !== start) throw new Error('it holds bytes that belong to no file');
  return files;
}

/** Reads the last 22 bytes, which say where the list of files is and how long it is. */
function readEnd(archive: Buffer): { count: number; start: number; end: number } {
  const end = archive.length - END_LENGTH;
  if (end < 0 || archive.readUInt32LE(end) !== END_SIGNATURE) {
    throw new Error('it is not a plain zip archive');
  }
  const disks = archive.readUInt32LE(end + 4);
  const countOnDisk = archive.readUInt16LE(end + 8);
  const count = archive.readUInt16LE(end + 10);
  const size = archive.readUInt32LE(end + 12);
  const start = archive.readUInt32LE(end + 16);
  const commentLength = archive.readUInt16LE(end + 20);
  if (disks !== 0 || countOnDisk !== count || commentLength !== 0) {
    throw new Error('its end record is not plain');
  }
  // Python finds the list from its size, and others from its offset. Both must give one place.
  if (start + size !== end) throw new Error('its end record points to two lists of files');
  return { count, start, end };
}

interface Listing {
  readonly path: string;
  /** The fields that the entry's own header repeats, name included. */
  readonly shared: Buffer;
  readonly method: number;
  readonly checksum: number;
  readonly packedSize: number;
  readonly size: number;
  readonly offset: number;
  readonly next: number;
}

function readListing(archive: Buffer, position: number): Listing {
  if (archive.readUInt32LE(position) !== DIRECTORY_SIGNATURE) {
    throw new Error('its list of files is damaged');
  }
  const next = position + DIRECTORY_LENGTH + archive.readUInt16LE(position + 28);
  const name = archive.subarray(position + DIRECTORY_LENGTH, next);
  const path = name.toString('latin1');
  checkPath(path);

  const version = archive.readUInt16LE(position + 6);
  const flags = archive.readUInt16LE(position + 8);
  const extraLength = archive.readUInt16LE(position + 30);
  const commentLength = archive.readUInt16LE(position + 32);
  const disk = archive.readUInt16LE(position + 34);
  if (version !== ZIP_VERSION || flags !== 0 || disk !== 0) {
    throw new Error(`${path} uses zip features that a wheel does not need`);
  }
  if (extraLength !== 0 || commentLength !== 0) {
    throw new Error(`${path} has an extra field or a comment`);
  }
  // The upper half holds the Unix file type and permissions. Links and devices are not files.
  const attributes = archive.readUInt32LE(position + 38);
  const fileType = attributes >>> 28;
  if ((attributes & 0xffff) !== 0 || (fileType !== 0 && fileType !== 8)) {
    throw new Error(`${path} is not an ordinary file`);
  }
  return {
    path,
    shared: Buffer.concat([archive.subarray(position + 6, position + 32), name]),
    method: archive.readUInt16LE(position + 10),
    checksum: archive.readUInt32LE(position + 16),
    packedSize: archive.readUInt32LE(position + 20),
    size: archive.readUInt32LE(position + 24),
    offset: archive.readUInt32LE(position + 42),
    next,
  };
}

function checkPath(path: string): void {
  // Printable ASCII only, so that no two programs can decode or shorten a name differently.
  // An absolute path starts with an empty part and a folder ends with one. Backslashes and colons
  // are Windows paths.
  const plain = /^[\x20-\x7e]+$/.test(path) && !/[\\:]/.test(path);
  if (!plain || path.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error('it holds a path that is not a plain file path');
  }
}

function readEntry(archive: Buffer, entry: Listing): { content: Buffer; next: number } {
  const { path, shared, offset } = entry;
  const dataStart = offset + 4 + shared.length;
  const next = dataStart + entry.packedSize;
  if (
    archive.readUInt32LE(offset) !== LOCAL_SIGNATURE ||
    !archive.subarray(offset + 4, dataStart).equals(shared)
  ) {
    throw new Error(`${path} has a header that disagrees with the list of files`);
  }
  const content = unpack(archive.subarray(dataStart, next), entry);
  if (content.length !== entry.size || crc32(content) !== entry.checksum) {
    throw new Error(`${path} does not match its size and checksum`);
  }
  return { content, next };
}

function unpack(packed: Buffer, { method, size, path }: Listing): Buffer {
  if (method === 0) return packed;
  if (method !== 8) throw new Error(`${path} uses an unknown compression method`);
  // With `info`, zlib also says how much it read. Its published types leave that out.
  const { buffer, engine } = inflateRawSync(packed, {
    maxOutputLength: Math.max(size, 1),
    info: true,
  }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
  if (engine.bytesWritten !== packed.length) {
    throw new Error(`${path} has bytes after its compressed data`);
  }
  return buffer;
}
