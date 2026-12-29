import { crc32, deflateRawSync } from 'node:zlib';

export interface SyntheticEntry {
  readonly path: string;
  readonly content: string;
  /** Overrides for building damaged or hostile archives. */
  readonly crc?: number;
  readonly flags?: number;
  readonly method?: number;
  readonly declaredSize?: number;
}

/** Builds a real zip archive in memory. The first entry is stored and the rest are compressed. */
export function buildZip(entries: readonly SyntheticEntry[]): Buffer {
  const bodies: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  entries.forEach((entry, index) => {
    const name = Buffer.from(entry.path, 'utf8');
    const content = Buffer.from(entry.content, 'utf8');
    const stored = index === 0;
    const data = stored ? content : deflateRawSync(content);
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(entry.flags ?? 0, 2);
    shared.writeUInt16LE(entry.method ?? (stored ? 0 : 8), 4);
    shared.writeUInt32LE(entry.crc ?? crc32(content), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(entry.declaredSize ?? content.length, 18);
    shared.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), shared, name, data]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(
      Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), shared, tail, name]),
    );
    bodies.push(local);
    offset += local.length;
  });
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...bodies, central, end]);
}

/**
 * A tiny wheel laid out like upstream's: the version stamped into `__init__.py` and into the name
 * and contents of the `.dist-info` folder, which is what differs between any two real releases.
 * `files` adds to or replaces the defaults; `null` leaves a file out. `{dist}` stands for the
 * `.dist-info` folder.
 */
export function buildWheel(
  version: string,
  files: Readonly<Record<string, string | null>> = {},
): Buffer {
  const dist = `fuck_data_brokers-${version}.dist-info`;
  const defaults: Record<string, string | null> = {
    'fuck_data_brokers/__init__.py': `"""Synthetic."""\n\nVERSION = '${version}'\n__version__ = VERSION\n`,
    'fuck_data_brokers/cli.py': 'def main():\n    return 0\n',
    'fuck_data_brokers/data/brokers.json': '[{"name": "Example Broker"}]\n',
    '{dist}/METADATA': `Metadata-Version: 2.4\nName: fuck-data-brokers\nVersion: ${version}\nRequires-Python: >=3.8\n\n# Read me\n`,
    '{dist}/WHEEL': 'Wheel-Version: 1.0\nGenerator: synthetic 1.0\nTag: py3-none-any\n',
    '{dist}/entry_points.txt':
      '[console_scripts]\nfuck-data-brokers = fuck_data_brokers.cli:main\n',
    '{dist}/RECORD': `synthetic record of ${version}\n`,
  };
  return buildZip(
    Object.entries({ ...defaults, ...files }).flatMap(([path, content]) =>
      content === null ? [] : [{ path: path.replace('{dist}', dist), content }],
    ),
  );
}
