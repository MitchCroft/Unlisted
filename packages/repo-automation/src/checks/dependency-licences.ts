const ALLOWED: ReadonlySet<string> = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  'BlueOak-1.0.0',
  '0BSD',
]);

/** Lets development packages with these names have a licence that is not on the list. */
export interface LicenceException {
  readonly packages: RegExp;
  readonly licence: string;
  readonly reason: string;
}

export const licenceExceptions: readonly LicenceException[] = [
  {
    packages: /^lightningcss(-[a-z0-9-]+)?$/,
    licence: 'MPL-2.0',
    reason:
      'Vite 8 needs it to build the web app. It is used unchanged and nothing of it is shipped.',
  },
  {
    packages: /^axe-core$/,
    licence: 'MPL-2.0',
    reason:
      'Looks at the pages in the tests of the web app. It is used unchanged and nothing of it is shipped.',
  },
  {
    packages: /^mdn-data$/,
    licence: 'CC0-1.0',
    reason: 'Facts about CSS that jsdom reads in tests. CC0 gives up all rights to them.',
  },
];

/**
 * Whether a licence expression such as `(MIT OR GPL-2.0) AND ISC` can be met with allowed licences
 * only. AND binds tighter than OR. Anything it cannot read counts as not allowed.
 */
function isAllowed(expression: string): boolean {
  const tokens = expression.match(/[()]|[^\s()]+/g) ?? [];
  // Going past the end means that the expression could not be read.
  let position = 0;

  const single = (): boolean => {
    const token = tokens[position++];
    if (token !== '(') return token !== undefined && ALLOWED.has(token);
    const inside = either();
    if (tokens[position++] !== ')') position = tokens.length + 1;
    return inside;
  };
  const all = (): boolean => {
    let result = single();
    while (tokens[position] === 'AND') {
      position++;
      result = single() && result;
    }
    return result;
  };
  const either = (): boolean => {
    let result = all();
    while (tokens[position] === 'OR') {
      position++;
      result = all() || result;
    }
    return result;
  };

  const result = either();
  return result && position === tokens.length;
}

/** Checks every package in a parsed `package-lock.json`, without using the network. */
export function checkLicences(
  lock: unknown,
  exceptions: readonly LicenceException[],
): { problems: string[]; unusedExceptions: LicenceException[] } {
  const { packages = {} } = lock as {
    packages?: Record<string, { license?: unknown; link?: boolean; dev?: boolean }>;
  };
  // The other entries are this repository's own packages, and links to them.
  const installed = Object.entries(packages).filter(
    ([path, entry]) => path.includes('node_modules/') && entry.link !== true,
  );
  if (installed.length === 0) throw new Error('The lock file lists no packages.');

  const used = new Set<LicenceException>();
  const problems = installed.flatMap(([path, { license, dev }]) => {
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    if (typeof license !== 'string' || license === '') return [`${name}: no licence stated`];
    if (isAllowed(license)) return [];
    const exception = exceptions.find(
      (one) => dev === true && one.packages.test(name) && one.licence === license,
    );
    if (exception === undefined) return [`${name}: ${license} is not allowed`];
    used.add(exception);
    return [];
  });
  return { problems, unusedExceptions: exceptions.filter((one) => !used.has(one)) };
}
