import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';

export interface SyntheticEntry {
  readonly path: string;
  readonly content: string;
  /** Overrides for building damaged or hostile archives. */
  readonly crc?: number;
  readonly flags?: number;
  readonly method?: number;
  readonly declaredSize?: number;
  /** The path in the entry's own header, when it differs from the one in the list of files. */
  readonly localPath?: string;
  /** Changes one byte of the entry's own header, so it disagrees with the list of files. */
  readonly localFlip?: number;
  readonly localExtra?: Buffer;
  readonly extra?: Buffer;
  readonly comment?: Buffer;
  readonly attributes?: number;
  /** The zip version needed to read the entry. */
  readonly version?: number;
  /** The number of the disk the entry is said to be on. */
  readonly entryDisk?: number;
  /** Bytes after the compressed data, counted as part of it. */
  readonly packedTail?: Buffer;
  /** Bytes after the entry that nothing accounts for. */
  readonly gap?: Buffer;
}

/** Overrides for the archive as a whole. */
export interface SyntheticArchive {
  readonly prefix?: Buffer;
  readonly beforeEnd?: Buffer;
  readonly after?: Buffer;
  readonly directorySize?: number;
  readonly directoryOffset?: number;
  readonly diskCount?: number;
  readonly totalCount?: number;
  readonly disk?: number;
}

const NOTHING = Buffer.alloc(0);

/** Builds a real zip archive in memory. The first entry is stored and the rest are compressed. */
export function buildZip(
  entries: readonly SyntheticEntry[],
  archive: SyntheticArchive = {},
): Buffer {
  const prefix = archive.prefix ?? NOTHING;
  const bodies: Buffer[] = [prefix];
  const directory: Buffer[] = [];
  let offset = prefix.length;
  entries.forEach((entry, index) => {
    const content = Buffer.from(entry.content, 'utf8');
    const stored = index === 0;
    const data = Buffer.concat([
      stored ? content : deflateRawSync(content),
      entry.packedTail ?? NOTHING,
    ]);
    const header = (path: string, extra: Buffer): Buffer => {
      const name = Buffer.from(path, 'utf8');
      const fields = Buffer.alloc(26);
      fields.writeUInt16LE(entry.version ?? 20, 0);
      fields.writeUInt16LE(entry.flags ?? 0, 2);
      fields.writeUInt16LE(entry.method ?? (stored ? 0 : 8), 4);
      fields.writeUInt32LE(entry.crc ?? crc32(content), 10);
      fields.writeUInt32LE(data.length, 14);
      fields.writeUInt32LE(entry.declaredSize ?? content.length, 18);
      fields.writeUInt16LE(name.length, 22);
      fields.writeUInt16LE(extra.length, 24);
      return Buffer.concat([fields, name, extra]);
    };

    const own = header(entry.localPath ?? entry.path, entry.localExtra ?? NOTHING);
    if (entry.localFlip !== undefined) {
      own.writeUInt8(own.readUInt8(entry.localFlip) ^ 1, entry.localFlip);
    }
    const local = Buffer.concat([
      Buffer.from('PK\x03\x04', 'latin1'),
      own,
      data,
      entry.gap ?? NOTHING,
    ]);

    const listed = header(entry.path, entry.extra ?? NOTHING);
    const comment = entry.comment ?? NOTHING;
    const tail = Buffer.alloc(14);
    tail.writeUInt16LE(comment.length, 0);
    tail.writeUInt16LE(entry.entryDisk ?? 0, 2);
    tail.writeUInt32LE(entry.attributes ?? 0, 6);
    tail.writeUInt32LE(offset, 10);
    directory.push(
      Buffer.from('PK\x01\x02\x14\x00', 'latin1'),
      listed.subarray(0, 26),
      tail,
      listed.subarray(26),
      comment,
    );
    bodies.push(local);
    offset += local.length;
  });
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(archive.disk ?? 0, 4);
  end.writeUInt16LE(archive.diskCount ?? entries.length, 8);
  end.writeUInt16LE(archive.totalCount ?? entries.length, 10);
  end.writeUInt32LE(archive.directorySize ?? central.length, 12);
  end.writeUInt32LE(archive.directoryOffset ?? offset, 16);
  return Buffer.concat([
    ...bodies,
    central,
    archive.beforeEnd ?? NOTHING,
    end,
    archive.after ?? NOTHING,
  ]);
}

/**
 * The files of a tiny wheel laid out like upstream's: the version stamped into `__init__.py` and
 * into the name and contents of the `.dist-info` folder, which is what differs between any two real
 * releases. `files` adds to or replaces the defaults; `null` leaves a file out. `{dist}` stands for
 * the `.dist-info` folder. RECORD lists the files and their hashes, unless `files` replaces it.
 */
export function wheelEntries(
  version: string,
  files: Readonly<Record<string, string | null>> = {},
): readonly SyntheticEntry[] {
  const dist = `fuck_data_brokers-${version}.dist-info`;
  const defaults: Record<string, string | null> = {
    'fuck_data_brokers/__init__.py': `"""Synthetic."""\n\nVERSION = '${version}'\n__version__ = VERSION\n`,
    'fuck_data_brokers/cli.py': 'def main():\n    return 0\n',
    'fuck_data_brokers/data/brokers.json': '[{"name": "Example Broker"}]\n',
    '{dist}/METADATA': `Metadata-Version: 2.4\nName: fuck-data-brokers\nVersion: ${version}\nRequires-Python: >=3.8\n\n# Read me\n`,
    '{dist}/WHEEL': 'Wheel-Version: 1.0\nGenerator: synthetic 1.0\nTag: py3-none-any\n',
    '{dist}/entry_points.txt':
      '[console_scripts]\nfuck-data-brokers = fuck_data_brokers.cli:main\n',
  };
  const entries = Object.entries({ ...defaults, ...files }).flatMap(([path, content]) =>
    content === null ? [] : [{ path: path.replace('{dist}', dist), content }],
  );
  if ('{dist}/RECORD' in files) return entries;
  const record = entries.map(({ path, content }) => {
    const hash = createHash('sha256').update(content).digest('base64url');
    return `${path},sha256=${hash},${String(Buffer.byteLength(content))}\n`;
  });
  const path = `${dist}/RECORD`;
  return [...entries, { path, content: `${record.join('')}${path},,\n` }];
}

export function buildWheel(
  version: string,
  files: Readonly<Record<string, string | null>> = {},
): Buffer {
  return buildZip(wheelEntries(version, files));
}
