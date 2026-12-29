import { describe, expect, it } from 'vitest';
import { readWheel } from './read-wheel.js';
import { buildZip, type SyntheticEntry } from './synthetic-wheel.test-helper.js';

const first: SyntheticEntry = { path: 'a/stored.txt', content: 'stored' };
const second: SyntheticEntry = { path: 'a/compressed.txt', content: 'compressed '.repeat(50) };
const both = [first, second];
const junk = Buffer.from('junk');

/** A Unicode Path extra field, which newer Pythons use in place of the entry's name. */
function unicodePath(path: string): Buffer {
  const field = Buffer.alloc(9);
  field.writeUInt16LE(0x7075, 0);
  field.writeUInt16LE(5 + path.length, 2);
  field.writeUInt8(1, 4);
  return Buffer.concat([field, Buffer.from(path)]);
}

/**
 * Two lists of files in one archive: a harmless one, found by the end record's offset, and a second
 * one inside its last entry's comment, found by the end record's size, as Python looks for it.
 */
function twoLists(): Buffer {
  const hidden = buildZip([{ ...first, content: 'hidden' }]);
  const list = hidden.subarray(hidden.indexOf('PK\x01\x02'), hidden.length - 22);
  return buildZip([first, { ...second, comment: list }], { directorySize: list.length });
}

/**
 * The first entry's comment or extra field is long enough to swallow the second entry's listing.
 * Python then sees one file, where a reader that only counts entries sees two.
 */
function swallowed(lengthField: number): Buffer {
  const archive = buildZip(both);
  const list = archive.indexOf('PK\x01\x02');
  archive.writeUInt16LE(46 + second.path.length, list + lengthField);
  return archive;
}

const listLength = 2 * 46 + first.path.length + second.path.length;

describe('[upstream-upgrade] readWheel', () => {
  it('reads stored and compressed files', () => {
    const files = readWheel(buildZip([...both, { path: 'a/empty.txt', content: '' }]));
    expect([...files].map(([path, bytes]) => [path, bytes.toString('utf8')])).toEqual([
      [first.path, first.content],
      [second.path, second.content],
      ['a/empty.txt', ''],
    ]);
  });

  it('accepts the attributes of an ordinary file', () => {
    const files = readWheel(buildZip([{ ...first, attributes: 0o100644 * 2 ** 16 }]));
    expect(files.size).toBe(1);
  });

  it.each<[string, Buffer]>([
    ['is not a zip archive', Buffer.from('not a wheel, whatever its name says')],
    ['is cut short at the start', buildZip(both).subarray(20)],
    ['is cut short at the end', buildZip(both).subarray(0, -1)],
    ['holds the same path twice', buildZip([first, first])],
    ['holds paths that differ only in case', buildZip([first, { ...first, path: 'A/stored.TXT' }])],
    ['holds a path that climbs out', buildZip([{ ...first, path: 'a/data/../cli.py' }])],
    ['holds an absolute path', buildZip([{ ...first, path: '/etc/example' }])],
    ['holds a Windows path', buildZip([{ ...first, path: 'a\\cli.py' }])],
    ['holds a path with a NUL', buildZip([{ ...first, path: 'a/cli.py\0.json' }])],
    ['holds a path outside ASCII', buildZip([{ ...first, path: 'a/cl\u0131.py' }])],
    ['holds a folder entry', buildZip([first, { path: 'a/', content: '' }])],
    ['holds a symbolic link', buildZip([{ ...first, attributes: 0o120777 * 2 ** 16 }])],
    ['has contents that do not match their checksum', buildZip([{ ...first, crc: 1 }])],
    ['has a file larger than it says', buildZip([first, { ...second, declaredSize: 5 }])],
    ['has a file smaller than it says', buildZip([first, { ...second, declaredSize: 5000 }])],
    ['has an encrypted file', buildZip([{ ...first, flags: 1 }])],
    ['has a flag set', buildZip([{ ...first, flags: 0x800 }])],
    ['uses an unknown compression method', buildZip([{ ...first, method: 12 }])],
    ['is on another disk', buildZip([{ ...first, entryDisk: 1 }])],
    ['needs a newer zip version', buildZip([{ ...first, version: 63 }])],
    ['holds a file marked as a folder', buildZip([{ ...first, attributes: 0x10 }])],
    ['hides a file in a comment', swallowed(32)],
    ['hides a file in an extra field', swallowed(30)],
    [
      'has unexplained bytes in the list of files',
      buildZip(both, { beforeEnd: junk, directorySize: listLength + junk.length }),
    ],
    ['has two lists of files', twoLists()],
    ['has a comment on an entry', buildZip([first, { ...second, comment: junk }])],
    ['renames an entry', buildZip([{ ...first, extra: unicodePath('a/cli.py') }])],
    ['has an extra field in one header only', buildZip([{ ...first, localExtra: junk }])],
    ['gives an entry two names', buildZip([{ ...first, localPath: 'a/storee.txt' }])],
    ['has bytes after the compressed data', buildZip([first, { ...second, packedTail: junk }])],
    ['has bytes after the stored data', buildZip([{ ...first, packedTail: junk }, second])],
    ['has bytes between entries', buildZip([{ ...first, gap: junk }, second])],
    ['has bytes before the list of files', buildZip([first, { ...second, gap: junk }])],
    ['has bytes before the first entry', buildZip(both, { prefix: junk })],
    ['has bytes after the list of files', buildZip(both, { beforeEnd: junk })],
    ['has bytes after the end record', buildZip(both, { after: junk })],
    ['gives the list of files a wrong size', buildZip(both, { directorySize: 60 })],
    ['gives the list of files a wrong offset', buildZip(both, { directoryOffset: 1 })],
    ['gives two different counts', buildZip(both, { diskCount: 1 })],
    ['counts too few files', buildZip(both, { diskCount: 1, totalCount: 1 })],
    ['counts too many files', buildZip(both, { diskCount: 3, totalCount: 3 })],
    ['is one part of several', buildZip(both, { disk: 1 })],
  ])('refuses an archive that %s', (_problem, archive) => {
    expect(() => readWheel(archive)).toThrow(/^Cannot read the wheel: /);
  });

  it('refuses an archive that unpacks to an unreasonable size before unpacking it', () => {
    const archive = buildZip([first, { ...second, declaredSize: 2 ** 31 }]);
    expect(() => readWheel(archive)).toThrow(/too large/);
  });

  // Every fixed field before the name: version needed, flags, method, time, checksum, sizes, lengths.
  it.each([0, 2, 4, 6, 8, 10, 14, 18, 22, 24])(
    'refuses an entry whose own header disagrees with the list of files at byte %i',
    (localFlip) => {
      const archive = buildZip([first, { ...second, localFlip }]);
      expect(() => readWheel(archive)).toThrow(/^Cannot read the wheel: /);
    },
  );
});
