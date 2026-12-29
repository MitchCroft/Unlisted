import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';

/**
 * Looks for personal data and keys in the repository's files. It cannot see names, street addresses
 * or passwords, so review still has to. What it accepts and why: docs/architecture/testing.md.
 */

export type LeakRule =
  | 'email-address'
  | 'phone-number'
  | 'private-key'
  | 'access-token'
  | 'cannot-be-scanned'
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

/** Lets one file hold one value that a rule would refuse. */
export interface AllowedValue {
  readonly file: string;
  readonly rule: LeakRule;
  /**
   * What the rule finds, joined from parts, because the scan reads the list of these too. For a file
   * that cannot be scanned it is the SHA-256 of the file. For a private key it is the SHA-256 of the
   * whole key, from the first dash to the last, without a line break at the end.
   */
  readonly value: string;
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
const hasOpaquePart = (path: string): boolean =>
  path.split(/[^\w-]+/).some((part) => part.length >= 16 && /\d/.test(part) && /[a-z]/i.test(part));

const PRIVATE_KEY = /-----BEGIN ((?:[A-Z\d]+ )*PRIVATE KEY(?: BLOCK)?-----)/g;

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

/** The key at the start of a text, up to its own end line, or undefined if it has none. */
function wholeKey(text: string, label: string): string | undefined {
  const end = `-----END ${label}`;
  const length = text.indexOf(end);
  const next = text.indexOf('-----BEGIN ', 1);
  if (length < 0 || (next >= 0 && next < length)) return undefined;
  return text.slice(0, length + end.length);
}

/** The services whose tokens are known, for docs/architecture/testing.md: keep the two in step. */
const ACCESS_TOKEN = new RegExp(
  [
    String.raw`\bgh[pousr]_[A-Za-z\d]{36,}`, // GitHub
    String.raw`\bgithub_pat_[A-Za-z\d_]{50,}`,
    String.raw`\b(?:AKIA|ASIA)[A-Z\d]{16}\b`, // AWS
    String.raw`\bxox[a-z]-[A-Za-z\d-]{16,}`, // Slack
    String.raw`\bhooks\.slack\.com/services/T\w+/B\w+/\w+`,
    String.raw`\bAIza[\w-]{35,}`, // Google
    String.raw`\bGOCSPX-[\w-]{20,}`,
    String.raw`\bnpm_[A-Za-z\d]{36,}`, // npm
    String.raw`\bsk-ant-[\w-]{20,}`, // Anthropic
    String.raw`\btk_[a-z\d]{29}\b`, // ntfy
    String.raw`\bSG\.[\w-]{22}\.[\w-]{43}`, // SendGrid
    String.raw`\bkey-[\da-f]{32}\b`, // Mailgun
    String.raw`\b[\da-f]{32}-[\da-f]{8}-[\da-f]{8}\b`,
    String.raw`\b[\da-f]{32}-us\d{1,2}\b`, // Mailchimp
    String.raw`\bx(?:keysib|smtpsib)-[\da-f]{64}-[A-Za-z\d]{16}`, // Brevo
    String.raw`\bre_[A-Za-z\d]{8}_[A-Za-z\d]{24}\b`, // Resend
    String.raw`\bmlsn\.[\da-f]{64}\b`, // MailerSend
  ].join('|'),
  'g',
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
].map((shape) => new RegExp(shape, 'gi'));

/** Any eight digits in a field that says it holds a phone number. */
const PHONE_FIELD = new RegExp(
  String.raw`(?<=(?:phone|mobile|fax|(?:\b|_)tel)(?:_?(?:number|no))?["']?\s{0,9}[:=]\s{0,9}["']?)\(?\d${digits(7, 14)}(?!\w)`,
  'gi',
);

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
  String.raw`(?<![\d+]|\d[-/.])(?:${YEAR}([-/.])${MONTH}\1${DAY}|(?:${DAY}([-/.])${MONTH}|${MONTH}([-/.])${DAY})(?:\2|\3)${YEAR})(?!\d|[-/.]\d)`,
  'g',
);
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

/**
 * Whether digits that look like a phone number in code are something else: the ten digits in order,
 * single digits, evenly spaced numbers, round sizes, or a piece of a list of bytes.
 */
function isOrdinary(value: string, before: string, after: string): boolean {
  if (value === '0123456789') return true;
  const groups = value.split(' ');
  if (groups.length < 3 || !groups.every((group) => /^\d+$/.test(group))) return false;
  if (groups.every((group) => group.length === 1)) return true;
  const arePairs = groups.every((group) => group.length === 2);
  // Sizes do not start with a zero, and many phone numbers do. Bytes can, but come in pairs.
  const mayBeSizes = !groups.some((group) => group.startsWith('0'));
  const numbers = groups.map(Number);
  const steps = numbers.slice(1).map((number, index) => number - (numbers[index] ?? 0));
  if (arePairs || mayBeSizes) {
    if (steps[0] !== 0 && steps.every((step) => step === steps[0])) return true;
  }
  if (mayBeSizes && steps.every((step) => step > 0)) {
    if ([8, 10].some((unit) => numbers.every((number) => number % unit === 0))) return true;
  }
  return (
    arePairs && (/(?:\b[\da-f]{2} ){2}$/i.test(before) || /^(?: [\da-f]{2}\b){2}/i.test(after))
  );
}

const phoneNumbers = (text: string, shapes: readonly RegExp[]): RegExpExecArray[] =>
  shapes.flatMap((shape) =>
    [...text.matchAll(shape)].filter(([value]) => !isReservedNumber(value)),
  );

/** Makes two ways to write the same value equal. */
const sameForm = (rule: LeakRule, value: string): string => {
  if (rule === 'phone-number') return value.replace(/[^\d+]/g, '');
  return rule === 'email-address' ? value.toLowerCase() : value;
};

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
  allowed: readonly AllowedValue[] = [],
): { findings: Finding[]; used: Set<AllowedValue> } {
  const used = new Set<AllowedValue>();
  const rawLines = text.split('\n');
  const lines = rawLines.map(unescape);
  const recorded = recordedLines(file, rawLines);
  const companies = STATE.test(file) ? companyAddresses(text) : new Set<string>();

  const findings = lines.flatMap((line, index) => {
    const isRecorded = recorded[index] ?? false;
    const rules = new Set<LeakRule>();
    const report = (rule: LeakRule, value: string | undefined): void => {
      if (!isAllowed(allowed, file, rule, value, used)) rules.add(rule);
    };

    for (const [address, host = ''] of line.matchAll(ADDRESS)) {
      if (!HAS_DOMAIN.test(host)) {
        if (isRecorded) report('host-without-domain', address);
      } else if (
        !RESERVED_DOMAIN.test(host) &&
        !NOT_AN_ADDRESS.test(address) &&
        !companies.has(address.toLowerCase())
      ) {
        report('email-address', address);
      }
    }
    for (const { index: start, 1: label = '' } of line.matchAll(PRIVATE_KEY)) {
      const rest = [line.slice(start), ...lines.slice(index + 1)].join('\n');
      const key = wholeKey(rest.replaceAll('\r', ''), label);
      report('private-key', key === undefined ? undefined : sha256(key));
    }
    for (const [token] of line.matchAll(ACCESS_TOKEN)) report('access-token', token);

    const plain = line.replace(ADDRESS, '|');
    if (isRecorded) {
      for (const [link, host = '', path = ''] of line.matchAll(LINK)) {
        if (!HAS_DOMAIN.test(host)) report('host-without-domain', link);
        else if (!RESERVED_DOMAIN.test(host)) report('outside-link', link);
        if (NAMED_TOKEN.test(path) || hasOpaquePart(path)) report('link-token', link);
      }
      const rest = plain.replace(TIME_FIELD, '|').replace(DATE, '|');
      for (const [value] of phoneNumbers(rest, [EIGHT_DIGITS])) report('phone-number', value);
    } else {
      const rest = plain.replace(LINK, '|').replace(DATE, '|');
      for (const [value] of phoneNumbers(rest, [PHONE_FIELD])) report('phone-number', value);
      for (const { 0: value, index: start } of phoneNumbers(rest, PHONE_SHAPES)) {
        const end = start + value.length;
        // Enough of the line around it to see two bytes, so that long lines stay quick to read.
        const [before, after] = [
          rest.slice(Math.max(0, start - 8), start),
          rest.slice(end, end + 8),
        ];
        if (!isOrdinary(value, before, after)) {
          report('phone-number', value);
        }
      }
    }
    return [...rules].map((rule) => ({ file, line: index + 1, rule }));
  });
  return { findings, used };
}

/** Whether the list allows a value, and notes the entry that does. A key without an end has no value, and is never allowed. */
function isAllowed(
  allowed: readonly AllowedValue[],
  file: string,
  rule: LeakRule,
  value: string | undefined,
  used: Set<AllowedValue>,
): boolean {
  if (value === undefined) return false;
  const entry = allowed.find(
    (one) =>
      one.file === file && one.rule === rule && sameForm(rule, one.value) === sameForm(rule, value),
  );
  if (entry !== undefined) used.add(entry);
  return entry !== undefined;
}

/** Kinds of file that hold no text. Any other file that cannot be read as text is a finding. */
const NOT_TEXT = new Set(
  ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'woff', 'woff2', 'ttf', 'otf'].map(
    (kind) => `.${kind}`,
  ),
);

/** Reads UTF-8, and UTF-16 that starts with its usual mark. Returns undefined for anything else. */
function decode(bytes: Buffer): string | undefined {
  const mark = bytes.toString('hex', 0, 2);
  const encoding = mark === 'fffe' ? 'utf-16le' : mark === 'feff' ? 'utf-16be' : 'utf-8';
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    return text.includes('\0') ? undefined : text;
  } catch {
    return undefined;
  }
}

/** Folders of installed or built files, and copies of other branches. */
const NOT_OURS = /(?:^|\/)(?:node_modules|dist|coverage|\.git|\.worktrees|\.claude\/worktrees)$/;

/** What .gitignore keeps out of the repository: real data and keys, and what computers add. */
const PRIVATE_TO_A_MACHINE =
  /(?:^|\/)(?:data|secrets|tmp|\.DS_Store|Thumbs\.db|\.env(?:\.(?!example$)[^/]*)?|[^/]*\.(?:key|pem))$/;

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
  options: { allowed: readonly AllowedValue[]; onlyCommittedFiles: boolean },
): { findings: Finding[]; unusedAllowed: Omit<AllowedValue, 'value'>[] } {
  const skip = (path: string): boolean =>
    NOT_OURS.test(path) || (!options.onlyCommittedFiles && PRIVATE_TO_A_MACHINE.test(path));
  const findings: Finding[] = [];
  const used = new Set<AllowedValue>();
  for (const file of listFiles(root, skip).sort()) {
    const bytes = readFileSync(join(root, file));
    const text = decode(bytes);
    if (text === undefined) {
      const rule = 'cannot-be-scanned';
      if (
        !NOT_TEXT.has(extname(file).toLowerCase()) &&
        !isAllowed(options.allowed, file, rule, sha256(bytes), used)
      ) {
        findings.push({ file, line: 1, rule });
      }
      continue;
    }
    const result = scanText(file, text, options.allowed);
    findings.push(...result.findings);
    for (const entry of result.used) used.add(entry);
  }
  // Without the values, because a failure shows these entries.
  const unusedAllowed = options.allowed
    .filter((entry) => !used.has(entry))
    .map(({ file, rule, reason }) => ({ file, rule, reason }));
  return { findings, unusedAllowed };
}
