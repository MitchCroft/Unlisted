import { crc32, inflateRawSync } from 'node:zlib';

/** The files in a wheel, by path. */
export type WheelFiles = ReadonlyMap<string, Buffer>;

const END_SIGNATURE = 0x06054b50;
const DIRECTORY_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
/** Upstream's wheels unpack to about 2 MB. */
const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;

/**
 * Reads a wheel, which is a zip archive, without writing anything to disk or running any of it. A
 * downloaded wheel is untrusted, so anything unusual (repeated or climbing paths, encryption, wrong
 * checksums) is refused: a file this reader saw differently from pip could hide a code change.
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
  const end = findEnd(archive);
  const count = archive.readUInt16LE(end + 10);
  const files = new Map<string, Buffer>();
  const seen = new Set<string>();
  let position = archive.readUInt32LE(end + 16);
  let unpacked = 0;

  for (let index = 0; index < count; index += 1) {
    if (archive.readUInt32LE(position) !== DIRECTORY_SIGNATURE) {
      throw new Error('its list of files is damaged');
    }
    const nameLength = archive.readUInt16LE(position + 28);
    const path = archive.toString('utf8', position + 46, position + 46 + nameLength);
    checkPath(path);
    // Compared without case, because some disks would write both to the same file.
    if (seen.has(path.toLowerCase())) throw new Error(`it holds ${path} more than once`);
    seen.add(path.toLowerCase());

    unpacked += archive.readUInt32LE(position + 24);
    if (unpacked > MAX_UNPACKED_BYTES) throw new Error('it is too large when unpacked');
    if (!path.endsWith('/')) files.set(path, readEntry(archive, position, path));

    position +=
      46 + nameLength + archive.readUInt16LE(position + 30) + archive.readUInt16LE(position + 32);
  }
  if (position !== end) throw new Error('its list of files is damaged');
  return files;
}

/** The end record is the last 22 bytes: a wheel has no archive comment. */
function findEnd(archive: Buffer): number {
  const end = archive.length - 22;
  if (end < 0 || archive.readUInt32LE(end) !== END_SIGNATURE) {
    throw new Error('it is not a complete zip archive');
  }
  return end;
}

function checkPath(path: string): void {
  const parts = path.replace(/\/$/, '').split('/');
  // An absolute path starts with an empty part. Backslashes and colons are Windows paths.
  if (/[\\:\0]/.test(path) || parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error('it holds an unsafe path');
  }
}

function readEntry(archive: Buffer, position: number, path: string): Buffer {
  const flags = archive.readUInt16LE(position + 8);
  const method = archive.readUInt16LE(position + 10);
  const checksum = archive.readUInt32LE(position + 16);
  const packedSize = archive.readUInt32LE(position + 20);
  const size = archive.readUInt32LE(position + 24);
  const local = archive.readUInt32LE(position + 42);
  if ((flags & 1) !== 0) throw new Error(`${path} is encrypted`);
  if (archive.readUInt32LE(local) !== LOCAL_SIGNATURE) throw new Error(`${path} is damaged`);

  const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
  const packed = archive.subarray(start, start + packedSize);
  const content = unpack(packed, method, size, path);
  if (content.length !== size || crc32(content) !== checksum) {
    throw new Error(`${path} does not match its size and checksum`);
  }
  return content;
}

function unpack(packed: Buffer, method: number, size: number, path: string): Buffer {
  if (method === 0) return packed;
  if (method === 8) return inflateRawSync(packed, { maxOutputLength: Math.max(size, 1) });
  throw new Error(`${path} uses an unknown compression method`);
}
