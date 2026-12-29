import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLicences, licenceExceptions } from './dependency-licences.js';

const lockWith = (packages: Record<string, object>): object => ({
  lockfileVersion: 3,
  packages: { '': { name: 'sample' }, ...packages },
});

const problemsWith = (entry: object): string[] =>
  checkLicences(lockWith({ 'node_modules/@scope/sample': entry }), []).problems;

describe('[dependency-licences] the rule', () => {
  it.each(['GPL-3.0-only', 'AGPL-3.0-or-later', 'LGPL-2.1', 'Something-1.0', 'UNLICENSED'])(
    'refuses %s and names the package',
    (license) => {
      expect(problemsWith({ license })).toEqual([`@scope/sample: ${license} is not allowed`]);
    },
  );

  it.each([{}, { license: '' }, { license: { type: 'MIT' } }])(
    'refuses a package that does not state its licence: %j',
    (entry) => {
      expect(problemsWith(entry)).toEqual(['@scope/sample: no licence stated']);
    },
  );

  it.each([
    'MIT',
    'MIT-0',
    'ISC',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'Apache-2.0',
    'BlueOak-1.0.0',
    '0BSD',
    '(MIT OR GPL-3.0-only)',
    'GPL-3.0-only OR MIT',
    'MIT AND ISC',
    'GPL-2.0 AND MIT OR ISC',
    '(MIT OR GPL-2.0) AND (GPL-2.0 OR ISC)',
  ])('accepts %s', (license) => {
    expect(problemsWith({ license })).toEqual([]);
  });

  it.each([
    'MIT AND GPL-3.0-only',
    'GPL-2.0 OR AGPL-3.0',
    'MIT AND (GPL-2.0 OR LGPL-3.0)',
    'Apache-2.0 WITH LLVM-exception',
    'SEE LICENSE IN MIT',
    'MIT OR',
    '(MIT',
    'MIT)',
    'MIT ISC',
    '(MIT ISC OR MIT',
    'OR MIT',
  ])('refuses %s', (license) => {
    expect(problemsWith({ license })).toEqual([`@scope/sample: ${license} is not allowed`]);
  });

  it("leaves out this repository's own packages, and includes copies further down", () => {
    const lock = lockWith({
      'packages/core': {},
      'node_modules/@unlisted/core': { link: true },
      'node_modules/a/node_modules/b': { license: 'GPL-2.0' },
    });
    expect(checkLicences(lock, []).problems).toEqual(['b: GPL-2.0 is not allowed']);
  });

  it('refuses a lock file it cannot read, instead of finding nothing wrong with it', () => {
    expect(() => checkLicences({}, [])).toThrow('no packages');
    expect(() => checkLicences(lockWith({}), [])).toThrow('no packages');
  });
});

describe('[dependency-licences] exceptions', () => {
  const exception = { packages: /^odd(-[a-z]+)?$/, licence: 'Odd-1.0', reason: 'made up' };

  it('covers development packages by name and licence, and nothing else', () => {
    const lock = lockWith({
      'node_modules/odd': { license: 'Odd-1.0', dev: true },
      'node_modules/odd-linux': { license: 'Odd-1.0', dev: true, optional: true },
      'node_modules/odder': { license: 'Odd-1.0', dev: true },
      'node_modules/x/node_modules/odd': { license: 'Odd-2.0', dev: true },
      'node_modules/y/node_modules/odd': { license: 'Odd-1.0' },
    });
    expect(checkLicences(lock, [exception])).toEqual({
      problems: [
        'odder: Odd-1.0 is not allowed',
        'odd: Odd-2.0 is not allowed',
        'odd: Odd-1.0 is not allowed',
      ],
      unusedExceptions: [],
    });
  });

  it('reports an exception that no package needs', () => {
    const lock = lockWith({ 'node_modules/odd': { license: 'MIT', dev: true } });
    expect(checkLicences(lock, [exception]).unusedExceptions).toEqual([exception]);
  });

  it('gives a reason for each one', () => {
    expect(licenceExceptions.filter(({ reason }) => reason.trim() === '')).toEqual([]);
  });
});

describe('[dependency-licences] this repository', () => {
  it('depends only on packages whose licence fits MIT', () => {
    const lock: unknown = JSON.parse(
      readFileSync(new URL('../../../../package-lock.json', import.meta.url), 'utf8'),
    );
    expect(checkLicences(lock, licenceExceptions)).toEqual({ problems: [], unusedExceptions: [] });
  });
});
