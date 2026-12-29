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
    packages: /^mdn-data$/,
    licence: 'CC0-1.0',
    reason: 'Facts about CSS that jsdom reads in tests. CC0 gives up all rights to them.',
  },
];

export function checkLicences(
  _lock: unknown,
  _exceptions: readonly LicenceException[],
): { problems: string[]; unusedExceptions: LicenceException[] } {
  return { problems: [], unusedExceptions: [] };
}
