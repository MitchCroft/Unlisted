import { describe, expect, it } from 'vitest';
import { readWheel } from './read-wheel.js';
import { buildZip, type SyntheticEntry } from './synthetic-wheel.test-helper.js';

const first: SyntheticEntry = { path: 'a/stored.txt', content: 'stored' };
const second: SyntheticEntry = { path: 'a/compressed.txt', content: 'compressed '.repeat(50) };

describe('[upstream-upgrade] readWheel', () => {
  it('reads stored and compressed files', () => {
    const files = readWheel(buildZip([first, second]));
    expect([...files].map(([path, bytes]) => [path, bytes.toString('utf8')])).toEqual([
      [first.path, first.content],
      [second.path, second.content],
    ]);
  });

  it('leaves out folder entries', () => {
    const files = readWheel(buildZip([first, { path: 'a/', content: '' }]));
    expect([...files.keys()]).toEqual([first.path]);
  });

  it.each<[string, Buffer]>([
    ['is not a zip archive', Buffer.from('not a wheel')],
    ['is cut short', buildZip([first, second]).subarray(20)],
    ['holds the same path twice', buildZip([first, first])],
    ['holds paths that differ only in case', buildZip([first, { ...first, path: 'A/stored.TXT' }])],
    ['holds a path that climbs out', buildZip([{ ...first, path: 'a/data/../cli.py' }])],
    ['holds an absolute path', buildZip([{ ...first, path: '/etc/example' }])],
    ['holds a Windows path', buildZip([{ ...first, path: 'a\\cli.py' }])],
    ['has contents that do not match their checksum', buildZip([{ ...first, crc: 1 }])],
    ['has a file larger than it says', buildZip([first, { ...second, declaredSize: 5 }])],
    ['has an encrypted file', buildZip([{ ...first, flags: 1 }])],
    ['uses an unknown compression method', buildZip([{ ...first, method: 12 }])],
    ['unpacks to an unreasonable size', buildZip([first, { ...second, declaredSize: 2 ** 31 }])],
  ])('refuses an archive that %s', (_problem, archive) => {
    expect(() => readWheel(archive)).toThrow(/^Cannot read the wheel: /);
  });
});
