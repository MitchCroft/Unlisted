import { describe, expect, it } from 'vitest';
import { classifyRelease, type ReleaseClassification } from './classify-release.js';
import { readWheel } from './read-wheel.js';
import { buildWheel, buildZip, wheelEntries } from './synthetic-wheel.test-helper.js';

const OLD = '1.0.0.post202601010000';
const NEW = '1.0.0.post202601020000';

function classify(
  candidate: Readonly<Record<string, string | null>>,
  pinned: Readonly<Record<string, string | null>> = {},
): ReleaseClassification {
  return classifyRelease(readWheel(buildWheel(OLD, pinned)), readWheel(buildWheel(NEW, candidate)));
}

/** Synthetic metadata: `headers` go between the version and the read-me. */
function metadata(headers = '', version = NEW, name = 'fuck-data-brokers'): string {
  return `Metadata-Version: 2.4\nName: ${name}\nVersion: ${version}\nRequires-Python: >=3.8\n${headers}\n# Read me\n`;
}

const newBrokers = { 'fuck_data_brokers/data/brokers.json': '[{"name": "Another Broker"}]\n' };

describe('[upstream-upgrade] classifyRelease', () => {
  it('calls a release data-only when just the broker lists and the version stamp changed', () => {
    expect(classify(newBrokers)).toEqual({
      kind: 'data-only',
      from: OLD,
      to: NEW,
      changes: [
        { path: 'fuck_data_brokers/data/brokers.json', change: 'modified', category: 'data' },
      ],
    });
  });

  it('calls a release code when a module changed, even if data changed too', () => {
    expect(classify({ ...newBrokers, 'fuck_data_brokers/cli.py': 'print("new")\n' })).toEqual({
      kind: 'code',
      from: OLD,
      to: NEW,
      changes: [
        { path: 'fuck_data_brokers/cli.py', change: 'modified', category: 'code' },
        { path: 'fuck_data_brokers/data/brokers.json', change: 'modified', category: 'data' },
      ],
    });
  });

  it('ignores the read-me text and the build tool, which never run', () => {
    const result = classify({
      ...newBrokers,
      '{dist}/METADATA': `Metadata-Version: 2.4\nName: fuck-data-brokers\nVersion: ${NEW}\nRequires-Python: >=3.8\n\n# New text\n`,
      '{dist}/WHEEL': 'Wheel-Version: 1.0\nGenerator: synthetic 2.0\nTag: py3-none-any\n',
    });
    expect(result.kind).toBe('data-only');
  });

  it.each<[string, Readonly<Record<string, string | null>>]>([
    [
      'other code in __init__.py',
      {
        'fuck_data_brokers/__init__.py': `"""Synthetic."""\n\nVERSION = '${NEW}'\n__version__ = VERSION\nprint("new")\n`,
      },
    ],
    [
      'a version stamp that is not the version of the wheel',
      {
        'fuck_data_brokers/__init__.py': `"""Synthetic."""\n\nVERSION = '9.9.9'\n__version__ = VERSION\n`,
      },
    ],
    [
      'no version stamp',
      { 'fuck_data_brokers/__init__.py': '"""Synthetic."""\n\nVERSION\n__version__ = VERSION\n' },
    ],
    ['a new module', { 'fuck_data_brokers/extra.py': '' }],
    ['a removed module', { 'fuck_data_brokers/cli.py': null }],
    ['a module inside the data folder', { 'fuck_data_brokers/data/run.py': '' }],
    ['a file of an unknown kind in the data folder', { 'fuck_data_brokers/data/run.so': '' }],
    ['a file outside the package', { 'extra.pth': 'import os\n' }],
    ['a data folder outside the package', { 'data/brokers.json': '[]' }],
    ['a new command', { '{dist}/entry_points.txt': '[console_scripts]\nother = other:main\n' }],
    ['a new licence', { '{dist}/licenses/LICENSE': 'Other terms\n' }],
    ['a new dependency', { '{dist}/METADATA': metadata('Requires-Dist: example\n') }],
    [
      'a dependency in other letter case',
      { '{dist}/METADATA': metadata('requires-dist: example\n') },
    ],
    [
      'a dependency on a continued line',
      { '{dist}/METADATA': metadata('Requires-Dist:\n example\n') },
    ],
    [
      'a header that begins like the version',
      { '{dist}/METADATA': metadata('Version-Note: example\n') },
    ],
    [
      'another kind of wheel',
      { '{dist}/WHEEL': 'Wheel-Version: 1.0\nGenerator: synthetic 1.0\nTag: cp313-none-any\n' },
    ],
    [
      'text below the wheel headers',
      {
        '{dist}/WHEEL': 'Wheel-Version: 1.0\nGenerator: synthetic 1.0\nTag: py3-none-any\n\nMore\n',
      },
    ],
  ])('calls a release code when it has %s', (_what, files) => {
    const result = classify({ ...newBrokers, ...files });
    expect(result.kind).toBe('code');
    expect(result.changes.filter((change) => change.category === 'code')).toHaveLength(1);
  });

  it.each<[string, Readonly<Record<string, string | null>>]>([
    ['has no metadata', { '{dist}/METADATA': null }],
    ['has two sets of metadata', { 'other-1.0.dist-info/METADATA': 'Name: other\nVersion: 1\n' }],
    [
      'hides a changed command behind a copy of the old one',
      {
        '{dist}/entry_points.txt': '[console_scripts]\nother = other:main\n',
        '.dist-info/entry_points.txt':
          '[console_scripts]\nfuck-data-brokers = fuck_data_brokers.cli:main\n',
      },
    ],
    ['is another package', { '{dist}/METADATA': metadata('', NEW, 'other') }],
    ['gives two different versions', { '{dist}/METADATA': metadata('', '1.0.0.post202601030000') }],
    ['gives its version twice', { '{dist}/METADATA': metadata(`Version: ${NEW}\n`) }],
    [
      'gives its version twice, once in lower case',
      { '{dist}/METADATA': metadata(`version: ${NEW}\n`) },
    ],
    ['gives its name twice', { '{dist}/METADATA': metadata('Name: other\n') }],
    [
      'hides a dependency behind a carriage return',
      { '{dist}/METADATA': metadata('Requires-Python: >=3.8\rRequires-Dist: example\n') },
    ],
    [
      'hides a dependency behind a carriage return in the version line',
      { '{dist}/METADATA': metadata('', `${NEW}\rRequires-Dist: example`) },
    ],
    [
      'hides a header behind a carriage return in the build tool line',
      {
        '{dist}/WHEEL':
          'Wheel-Version: 1.0\nGenerator: synthetic 1.0\rRoot-Is-Purelib: false\nTag: py3-none-any\n',
      },
    ],
    [
      'names its build tool twice',
      {
        '{dist}/WHEEL':
          'Wheel-Version: 1.0\nGenerator: synthetic 1.0\nGenerator: other 1.0\nTag: py3-none-any\n',
      },
    ],
    ['has a metadata line that is not a header', { '{dist}/METADATA': metadata('example\n') }],
    ['has no list of its files', { '{dist}/RECORD': null }],
    ['has a wrong list of its files', { '{dist}/RECORD': '../../../bin/example,,\n' }],
  ])('refuses a wheel that %s', (_problem, files) => {
    expect(() => classify(files)).toThrow(/^Cannot classify the release: /);
  });

  it.each([
    ['is Python code', "1.0'+str(print('example'))+'"],
    ['is not a post-release', '1.0.0'],
    ['has leading zeros', '1.0.0.post0202601020000'],
    ['has a local part', `${NEW}+local`],
  ])('refuses a wheel whose version %s', (_problem, version) => {
    const pinned = readWheel(buildWheel(OLD));
    expect(() => classifyRelease(pinned, readWheel(buildWheel(version)))).toThrow(
      /^Cannot classify the release: .*version/,
    );
  });

  it.each([
    ['the pinned release itself', OLD],
    ['an older release', '1.0.0.post202512310000'],
    ['an older release with fewer digits', '1.0.0.post9'],
    ['an older release with a higher post number', '0.9.9.post202612310000'],
  ])('refuses %s as an upgrade', (_what, version) => {
    const pinned = readWheel(buildWheel(OLD));
    const candidate = readWheel(buildWheel(version, newBrokers));
    expect(() => classifyRelease(pinned, candidate)).toThrow(/not newer/);
  });

  it('accepts a higher release number with a lower post number as newer', () => {
    const candidate = readWheel(buildWheel('1.0.1.post1', newBrokers));
    expect(classifyRelease(readWheel(buildWheel(OLD)), candidate).kind).toBe('data-only');
  });

  it('never calls a release data-only when neither wheel has a version stamp', () => {
    const unstamped = { 'fuck_data_brokers/__init__.py': 'VERSION\n' };
    expect(classify({ ...newBrokers, ...unstamped }, unstamped).kind).toBe('code');
  });

  it('refuses a new data file that pip would install as a module', () => {
    const name = 'fuck_data_brokers/cli/__init__.py';
    const extra = Buffer.concat([
      Buffer.from([0x75, 0x70, 5 + name.length, 0, 1, 0, 0, 0, 0]),
      Buffer.from(name),
    ]);
    const path = 'fuck_data_brokers/data/new.json';
    const entries = wheelEntries(NEW, { [path]: 'print("new")' }).map((entry) =>
      entry.path === path ? { ...entry, extra, localExtra: extra } : entry,
    );
    expect(() => classifyRelease(readWheel(buildWheel(OLD)), readWheel(buildZip(entries)))).toThrow(
      /^Cannot read the wheel: /,
    );
  });
});
