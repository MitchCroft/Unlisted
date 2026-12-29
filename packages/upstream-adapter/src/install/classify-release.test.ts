import { describe, expect, it } from 'vitest';
import { classifyRelease, type ReleaseClassification } from './classify-release.js';
import { readWheel } from './read-wheel.js';
import { buildWheel } from './synthetic-wheel.test-helper.js';

const OLD = '1.0.0.post202601010000';
const NEW = '1.0.0.post202601020000';

function classify(
  candidate: Readonly<Record<string, string | null>>,
  pinned: Readonly<Record<string, string | null>> = {},
): ReleaseClassification {
  return classifyRelease(readWheel(buildWheel(OLD, pinned)), readWheel(buildWheel(NEW, candidate)));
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
    ['a new module', { 'fuck_data_brokers/extra.py': '' }],
    ['a removed module', { 'fuck_data_brokers/cli.py': null }],
    ['a module inside the data folder', { 'fuck_data_brokers/data/run.py': '' }],
    ['a file of an unknown kind in the data folder', { 'fuck_data_brokers/data/run.so': '' }],
    ['a file outside the package', { 'extra.pth': 'import os\n' }],
    ['a data folder outside the package', { 'data/brokers.json': '[]' }],
    ['a new command', { '{dist}/entry_points.txt': '[console_scripts]\nother = other:main\n' }],
    ['a new licence', { '{dist}/licenses/LICENSE': 'Other terms\n' }],
    [
      'a new dependency',
      {
        '{dist}/METADATA': `Metadata-Version: 2.4\nName: fuck-data-brokers\nVersion: ${NEW}\nRequires-Python: >=3.8\nRequires-Dist: example\n\n# Read me\n`,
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
    [
      'is another package',
      { '{dist}/METADATA': `Metadata-Version: 2.4\nName: other\nVersion: ${NEW}\n\n` },
    ],
    [
      'gives two different versions',
      { '{dist}/METADATA': 'Metadata-Version: 2.4\nName: fuck-data-brokers\nVersion: 9.9.9\n\n' },
    ],
  ])('refuses a wheel that %s', (_problem, files) => {
    expect(() => classify(files)).toThrow(/^Cannot classify the release: /);
  });
});
