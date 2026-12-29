import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Looks for personal data and keys in the repository's files. It cannot see names, street addresses
 * or passwords, so review still has to. What it accepts and why: docs/architecture/testing.md.
 */

export type LeakRule =
  | 'email-address'
  | 'phone-number'
  | 'private-key'
  | 'access-token'
  // The rest only apply to recorded texts, because ordinary code and documents need such things.
  | 'host-without-domain'
  | 'outside-link'
  | 'link-token';

/** Where something was found. It never holds the value, because the logs of CI are public. */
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

const RESERVED_DOMAIN = /(?:^|\.)(?:example\.(?:org|com|net)|example|test|invalid)$/i;

/** What comes before the sign is limited in length, so that long lines stay quick to read. */
const ADDRESS =
  /(?<![\p{L}\d._+%-])[\p{L}\d._+%-]{1,64}(?:@|%40)(\[[\d.:a-f]+\]|[\p{L}\d-]+(?:\.[\p{L}\d-]+)*)/giu;
const HAS_DOMAIN = /\.(?:\p{L}{2,}|xn--[a-z\d-]+)$/iu;
const NOT_AN_ADDRESS = /^git@github\.com$|@\dx\.(?:png|jpe?g|gif|webp|svg)$/i;

const LINK =
  /\bhttps?:\/\/(?:[^\s/?#@"'<>]*@)?([^\s/?#:."'<>()\\]+(?:\.[^\s/?#:."'<>()\\]+)*)([^\s"'<>()\\]*)/gi;
const NAMED_TOKEN = /[?&](?:token|key|code|auth|sig|signature|id)=[^&#]/i;
const OPAQUE_PART = /(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{16,}/i;

const PRIVATE_KEY = /-----BEGIN (?:[A-Z\d]+ )*PRIVATE KEY(?: BLOCK)?-----/;
const ACCESS_TOKEN = new RegExp(
  [
    String.raw`\bgh[pousr]_[A-Za-z\d]{36}`,
    String.raw`\bgithub_pat_[A-Za-z\d_]{50}`,
    String.raw`\b(?:AKIA|ASIA)[A-Z\d]{16}\b`,
    String.raw`\bxox[a-z]-[A-Za-z\d-]{16}`,
    String.raw`\bhooks\.slack\.com/services/T\w+/B\w+/\w`,
    String.raw`\bAIza[\w-]{35}`,
    String.raw`\bGOCSPX-[\w-]{20}`,
    String.raw`\bnpm_[A-Za-z\d]{36}`,
    String.raw`\bsk-ant-[\w-]{20}`,
    String.raw`\btk_[a-z\d]{29}\b`,
  ].join('|'),
);

/** What may stand between two digits of one phone number, at most three in a row. */
const GAP = String.raw`[ \t().\/\u00a0\u2009\u202f\u2010-\u2013-]{0,3}`;
const BEFORE = String.raw`(?<![\w.]|[\w.][-/])`;
const AFTER = String.raw`(?![\w]|[-/.]\w)`;
const digits = (atLeast: number, atMost: number): string =>
  `(?:${GAP}\\d){${String(atLeast)},${String(atMost)}}`;

const PHONE_SHAPES = [
  // With a country code.
  String.raw`(?<![\w+])\+[1-9]${digits(7, 14)}${AFTER}`,
  // Australian, British and most European numbers start with one zero.
  String.raw`${BEFORE}\(?0[1-9]${digits(8, 9)}${AFTER}`,
  // North American, only when split in the usual way.
  String.raw`${BEFORE}(?:\([2-9]\d\d\) ?|[2-9]\d\d[ .\u00a0-])\d{3}[ .\u00a0-]\d{4}${AFTER}`,
  String.raw`(?<=\b(?:phone|mobile|telephone|tel)["']?\s*[:=]\s*["']?)\(?\d${digits(7, 14)}(?!\w)`,
].map((shape) => new RegExp(shape, 'gi'));

/** Any eight digits. Only for recorded texts: elsewhere most of these are something else. */
const EIGHT_DIGITS = new RegExp(String.raw`(?<!\w|\w-)\+?\(?\d${digits(7, 30)}(?!\w)`, 'g');

const RESERVED_NUMBERS = [
  // Australia (acma.gov.au, "Phone numbers for use in TV shows, films and creative works").
  /^(?:\+610?|0)[2378](?:5550|7010)\d{4}$/,
  /^(?:\+610?|0)491570(?:006|110|156|157|158|159|313|737)$/,
  // Britain (ofcom.org.uk, "Telephone numbers for use in TV and radio drama programmes").
  /^(?:\+440?|0)(?:1632960|7700900|2079460)\d{3}$/,
  // North America: 555-0100 to 555-0199 in every area.
  /^(?:\+?1)?[2-9]\d\d55501\d\d$/,
];

const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const MONTH = String.raw`(?:0?[1-9]|1[0-2])`;
const YEAR = String.raw`(?:19|20)\d\d`;
const DATE = new RegExp(
  String.raw`(?<!\d)(?:${YEAR}([-/.])${MONTH}\1${DAY}|(?:${DAY}([-/.])${MONTH}|${MONTH}([-/.])${DAY})(?:\2|\3)${YEAR})(?!\d)`,
  'g',
);
const UUID = /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi;
/** The times upstream records, in seconds. */
const TIME_FIELD = /"\w+_(?:at|due)": 1\d{9}\b/g;

const CORPUS = /^fixtures\/reply-corpus\/.*\.json$/;
const STATE = /^fixtures\/upstream-states\/.*\.json$/;

/** Turns the escapes that JSON and code use into what they stand for, so that nothing hides there. */
const unescape = (line: string): string =>
  line
    .replace(/\\u([\da-f]{4})/gi, (_all, code: string) =>
      String.fromCharCode(Number.parseInt(code, 16)),
    )
    .replace(/\\[nrt]/g, ' ');

const isReservedNumber = (value: string): boolean => {
  const plain = value.replace(/[^\d+]/g, '');
  return RESERVED_NUMBERS.some((range) => range.test(plain));
};

const hasPhoneNumber = (text: string, shapes: readonly RegExp[]): boolean =>
  shapes.some((shape) => (text.match(shape) ?? []).some((value) => !isReservedNumber(value)));

/** The addresses in a recorded state's own list of companies. Upstream takes them from public lists. */
function companyAddresses(text: string): Set<string> {
  try {
    const { brokers } = JSON.parse(text) as { brokers?: unknown };
    const addresses = JSON.stringify(brokers ?? {}).match(ADDRESS) ?? [];
    return new Set(addresses.map((address) => address.toLowerCase()));
  } catch {
    return new Set();
  }
}

/**
 * For each line, whether it is text that a person or a company wrote. A state's list of companies is
 * not: it is full of links and register numbers. Upstream writes the state with one key to a line.
 */
function recordedLines(file: string, lines: readonly string[]): readonly boolean[] {
  if (CORPUS.test(file)) return lines.map(() => true);
  if (!STATE.test(file)) return lines.map(() => false);
  const start = lines.findIndex((line) => /^ "brokers": \{$/.test(line));
  const length = start < 0 ? -1 : lines.slice(start).findIndex((line) => /^ \},?$/.test(line));
  return lines.map((_line, index) => length < 0 || index < start || index > start + length);
}

export function scanText(
  file: string,
  text: string,
  allowed: readonly AllowedAddress[] = [],
): { findings: Finding[]; used: Set<AllowedAddress> } {
  const used = new Set<AllowedAddress>();
  const lines = text.split('\n');
  const recorded = recordedLines(file, lines);
  const companies = STATE.test(file) ? companyAddresses(text) : new Set<string>();

  const isAllowed = (address: string, host: string): boolean => {
    if (RESERVED_DOMAIN.test(host) || NOT_AN_ADDRESS.test(address)) return true;
    if (companies.has(address.toLowerCase())) return true;
    const entry = allowed.find((one) => one.file === file && one.domain === host.toLowerCase());
    if (entry) used.add(entry);
    return entry !== undefined;
  };

  const rulesFor = (line: string, isRecorded: boolean): Set<LeakRule> => {
    const rules = new Set<LeakRule>();
    for (const [address, host = ''] of line.matchAll(ADDRESS)) {
      if (!HAS_DOMAIN.test(host)) {
        if (isRecorded) rules.add('host-without-domain');
      } else if (!isAllowed(address, host)) rules.add('email-address');
    }
    if (PRIVATE_KEY.test(line)) rules.add('private-key');
    if (ACCESS_TOKEN.test(line)) rules.add('access-token');

    const plain = line.replace(ADDRESS, '|');
    if (!isRecorded) {
      const rest = plain.replace(LINK, '|').replace(UUID, '|');
      if (hasPhoneNumber(rest, PHONE_SHAPES)) rules.add('phone-number');
      return rules;
    }
    for (const [, host = '', path = ''] of line.matchAll(LINK)) {
      if (!HAS_DOMAIN.test(host)) rules.add('host-without-domain');
      else if (!RESERVED_DOMAIN.test(host)) rules.add('outside-link');
      if (NAMED_TOKEN.test(path) || OPAQUE_PART.test(path)) rules.add('link-token');
    }
    const rest = plain.replace(TIME_FIELD, '|').replace(DATE, '|');
    if (hasPhoneNumber(rest, [EIGHT_DIGITS])) rules.add('phone-number');
    return rules;
  };

  const findings = lines.flatMap((line, index) =>
    [...rulesFor(unescape(line), recorded[index] ?? false)].map((rule) => ({
      file,
      line: index + 1,
      rule,
    })),
  );
  return { findings, used };
}

/** Folders of installed or built files, and copies of other branches. */
const NOT_OURS = /(?:^|\/)(?:node_modules|dist|coverage|\.git|\.worktrees|\.claude\/worktrees)$/;

/** What .gitignore keeps out of the repository: real data and keys belong there. */
const PRIVATE_TO_A_MACHINE =
  /(?:^|\/)(?:data|secrets|tmp|\.env(?:\.(?!example$)[^/]*)?|[^/]*\.(?:key|pem))$/;

function listFiles(root: string, skip: (path: string) => boolean, folder = ''): string[] {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = folder === '' ? entry.name : `${folder}/${entry.name}`;
    if (skip(path)) return [];
    if (entry.isDirectory()) return listFiles(root, skip, path);
    return entry.isFile() ? [path] : [];
  });
}

/**
 * Scans the files under `root`. With `onlyCommittedFiles` the caller says that nothing else is there,
 * so a file that .gitignore names was committed all the same, and is read too.
 */
export function scanRepository(
  root: string,
  options: { allowed: readonly AllowedAddress[]; onlyCommittedFiles: boolean },
): { findings: Finding[]; unusedAllowed: AllowedAddress[] } {
  const skip = (path: string): boolean =>
    NOT_OURS.test(path) || (!options.onlyCommittedFiles && PRIVATE_TO_A_MACHINE.test(path));
  const findings: Finding[] = [];
  const used = new Set<AllowedAddress>();
  for (const file of listFiles(root, skip).sort()) {
    const text = readFileSync(join(root, file), 'utf8');
    if (text.includes('\0')) continue; // Not text.
    const result = scanText(file, text, options.allowed);
    findings.push(...result.findings);
    for (const entry of result.used) used.add(entry);
  }
  return { findings, unusedAllowed: options.allowed.filter((entry) => !used.has(entry)) };
}
