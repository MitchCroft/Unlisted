export type LeakRule =
  | 'email-address'
  | 'phone-number'
  | 'private-key'
  | 'access-token'
  | 'host-without-domain'
  | 'outside-link'
  | 'link-token';

export interface Finding {
  readonly file: string;
  readonly line: number;
  readonly rule: LeakRule;
}

/** Lets one file name addresses at one domain. */
export interface AllowedAddress {
  readonly file: string;
  readonly domain: string;
  readonly reason: string;
}

export function scanText(
  _file: string,
  _text: string,
  _allowed: readonly AllowedAddress[] = [],
): { findings: Finding[]; used: Set<AllowedAddress> } {
  return { findings: [], used: new Set() };
}

export function scanRepository(
  _root: string,
  _options: { allowed: readonly AllowedAddress[]; onlyCommittedFiles: boolean },
): { findings: Finding[]; unusedAllowed: AllowedAddress[] } {
  return { findings: [], unusedAllowed: [] };
}
