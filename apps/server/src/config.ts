import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { isAbsolute } from 'node:path';
import {
  DEFAULT_SESSION_LIMITS,
  LETTERS_A_DAY,
  LONGEST_SETUP_CODE,
  ProblemError,
  Secret,
  isKeptFor,
  type DailyLimit,
  type SessionLimits,
  type WaysToSignIn,
} from '@unlisted/core';
import { coverEverybody, parseRange, type AddressRange } from './config-addresses.js';
import { readMessageSettings, type MessageSettings } from './config-messages.js';
import { readSignInSettings, type ServiceSettings } from './config-sign-in.js';

/** The environment variables from docs/design.md, Deployment and packaging, Configuration. */
export interface AppConfig {
  /** The address that people open: scheme, host name and port, without a slash at the end. */
  readonly baseUrl: string;
  /** Whether this is the app in its container image, which is the only place that sets the variable. */
  readonly isContainer: boolean;
  readonly dataRoot: string;
  readonly masterKey: Buffer;
  readonly databaseUrl: string;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  /** The IP address of the interface to listen on. `0.0.0.0` and `::` are every interface. */
  readonly listenAddress: string;
  readonly port: number;
  /**
   * The reverse proxies whose `X-Forwarded-For` is believed. Only app-visitor-address.ts uses this:
   * everything else takes the visitor's address from the request.
   */
  readonly trustedProxies: readonly AddressRange[];
  readonly jobIsolation: JobIsolation;
  /** Never yes for `https`, or for an address of this computer, which nobody else can listen to. */
  readonly isSignInWithoutEncryption: boolean;
  /** The code for the first admin that the operator has chosen, instead of one that the app makes. */
  readonly setupToken: Secret | undefined;
  readonly sessionLimits: SessionLimits;
  readonly waysToSignIn: WaysToSignIn;
  /** Undefined when nobody signs in through a service. */
  readonly service: ServiceSettings | undefined;
  readonly messages: MessageSettings;
  readonly daily: DailyLimit;
  /** Undefined when entries of the audit trail stay for good. */
  readonly auditKeptForDays: number | undefined;
  /** The full path of the system's own Python, which runs the jobs and the check of their limits. */
  readonly jobPython: string;
  /** The full path of the folder that upstream is installed in, and nothing else. */
  readonly upstreamFolder: string;
  /** The full path of the file with the certificates that mail servers are checked against. */
  readonly mailCertificates: string;
  /** All that a job gets of the environment of the app. Everything else of it stays in `loadConfig`. */
  readonly inheritedByJobs: Readonly<Partial<Record<(typeof INHERITED_BY_JOBS)[number], string>>>;
}

const INHERITED_BY_JOBS = ['PATH', 'LANG', 'LC_ALL', 'TZ'] as const;

/** What the check of the limits for jobs needs to know. */
export type JobSettings = Pick<AppConfig, 'isContainer' | 'jobIsolation' | 'jobPython'>;

/**
 * Whether the operator has accepted weaker protection. `weaker` changes nothing where the system can limit
 * jobs, and there is no word that switches the limits off.
 */
export type JobIsolation = 'required' | 'weaker';

export type Environment = Readonly<Record<string, string | undefined>>;
export type FileReader = (path: string) => string;

/**
 * Reads configuration from the environment. Every secret is also accepted as a file path through
 * a `_FILE` variable, so it never has to sit in a compose file. The file reader is injected so tests
 * need no real files.
 */
export function loadConfig(env: Environment, readFile: FileReader = defaultReader): AppConfig {
  const { isContainer, jobIsolation, jobPython } = readJobSettings(env);
  const sources: Sources = { env, readFile, jobIsolation };
  const keyText = secret(sources, 'SECRET_KEY');
  const masterKey = Buffer.from(keyText.trim(), 'base64');
  if (masterKey.length !== 32) {
    throw new ProblemError('START-03', 'SECRET_KEY must be 32 bytes, base64 encoded');
  }
  const level = optional(env, 'LOG_LEVEL') ?? 'info';
  if (level !== 'debug' && level !== 'info' && level !== 'warn' && level !== 'error') {
    throw new ProblemError('START-04', 'LOG_LEVEL must be debug, info, warn or error');
  }
  const baseUrl = parseBaseUrl(required(env, 'BASE_URL'));
  return {
    baseUrl,
    isContainer,
    dataRoot: required(env, 'DATA_ROOT'),
    masterKey,
    // Set but empty stays empty, so the start fails instead of quietly using a new, empty database.
    databaseUrl:
      optionalSecret(sources, 'DATABASE_URL')?.trim() ??
      env['DATABASE_URL'] ??
      'sqlite:./data/unlisted.db',
    logLevel: level,
    listenAddress: parseListenAddress(optional(env, 'LISTEN_ADDRESS') ?? '0.0.0.0'),
    port: parsePort(optional(env, 'PORT') ?? '3000'),
    trustedProxies: parseTrustedProxies(optional(env, 'TRUSTED_PROXIES')),
    jobIsolation,
    isSignInWithoutEncryption: checkEncryption(baseUrl, optional(env, 'ALLOW_HTTP_SIGN_IN')),
    setupToken: parseSetupToken(optionalSecret(sources, 'SETUP_TOKEN')),
    sessionLimits: {
      idleMs: parseHours(env, 'SESSION_IDLE_HOURS') ?? DEFAULT_SESSION_LIMITS.idleMs,
      absoluteMs: parseHours(env, 'SESSION_MAX_HOURS') ?? DEFAULT_SESSION_LIMITS.absoluteMs,
    },
    ...readSignInSettings({
      names: Object.keys(env).filter((name) => env[name] !== undefined),
      optional: (name) => optional(env, name),
      clientSecret: () => optionalSecret(sources, 'OIDC_CLIENT_SECRET'),
      baseUrl,
    }),
    messages: readMessageSettings((name) => optional(env, name)),
    daily: { letters: parseLettersADay(optional(env, 'LETTERS_A_DAY')), timeZone: timeZoneOf(env) },
    auditKeptForDays: parseAuditDays(optional(env, 'AUDIT_KEPT_FOR_DAYS')),
    jobPython,
    upstreamFolder: fullPath(env, 'UPSTREAM_FOLDER', 'folder', '/opt/unlisted/upstream'),
    mailCertificates: fullPath(
      env,
      'MAIL_CERTIFICATES',
      'file',
      '/etc/ssl/certs/ca-certificates.crt',
    ),
    inheritedByJobs: Object.fromEntries(
      INHERITED_BY_JOBS.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])),
    ),
  };
}

/** For the server, and for the command that checks the limits before the app is set up. */
export function readJobSettings(env: Environment): JobSettings {
  return {
    isContainer: optional(env, 'UNLISTED_CONTAINER') !== undefined,
    jobIsolation: readJobIsolation(env),
    jobPython: fullPath(env, 'JOB_PYTHON', 'file', '/usr/bin/python3'),
  };
}

/**
 * Only the exact word counts, so that nobody gets weaker protection by a slip. Unlike elsewhere, an empty
 * value is refused too: whoever has left the setting there without a word may think that it says something.
 */
function readJobIsolation(env: Environment): JobIsolation {
  const value = env['JOB_ISOLATION'];
  if (value === undefined) return 'required';
  if (value === 'required' || value === 'weaker') return value;
  throw new ProblemError(
    'START-22',
    'JOB_ISOLATION must be exactly required or weaker, in small letters, without spaces or ' +
      'quotes. Leave the whole setting out for required: it may not be empty',
  );
}

/** A job runs in the folder of a person, so any other path would be looked for there. */
function fullPath(env: Environment, name: string, what: 'file' | 'folder', usual: string): string {
  const value = optional(env, name) ?? usual;
  if (isAbsolute(value)) return value;
  throw new ProblemError(
    'JOB-06',
    `${name} must be the full path of a ${what}, from the first / on, such as ${usual}, without ` +
      'quotes',
  );
}

function parseBaseUrl(value: string): string {
  const text = value.trim();
  if (!/^https?:\/\/[^\s/?#@\\]+\/?$/i.test(text) || !URL.canParse(text)) {
    throw new ProblemError(
      'START-05',
      'BASE_URL must be https:// or http:// with a host name and, if needed, a port, and nothing ' +
        'after that, such as https://unlisted.example.org, without quotes. The app needs a host ' +
        'name of its own, so it cannot be under a path',
    );
  }
  return new URL(text).origin;
}

/** Names and addresses of this computer itself. What a browser sends there leaves it on no network. */
const THIS_COMPUTER = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

/**
 * Whether somebody in the network could read the passwords that people type. Stops the start then, unless
 * the operator has accepted that. With `https` the setting changes nothing.
 */
function checkEncryption(baseUrl: string, isAllowed: string | undefined): boolean {
  if (isAllowed !== undefined && isAllowed !== 'true' && isAllowed !== 'false') {
    throw new ProblemError(
      'START-27',
      'ALLOW_HTTP_SIGN_IN must be true or false, in small letters and without quotes. Leave it out ' +
        'for false',
    );
  }
  const { protocol, hostname } = new URL(baseUrl);
  if (protocol === 'https:' || THIS_COMPUTER.test(hostname)) return false;
  if (isAllowed === 'true') return true;
  throw new ProblemError(
    'START-25',
    'BASE_URL is an http:// address, so others in the network could read the passwords that people ' +
      'type. Use an https:// address with a reverse proxy in front of the app, or http://localhost to ' +
      'try it on this computer. Only for a home network where you trust everybody, set ' +
      'ALLOW_HTTP_SIGN_IN to true',
  );
}

/** The app makes one that nobody can guess. Somebody who types one tends to choose a short word. */
const SHORTEST_SETUP_TOKEN = 16;

function parseSetupToken(value: string | undefined): Secret | undefined {
  if (value === undefined) return undefined;
  const code = value.trim();
  if (code.length < SHORTEST_SETUP_TOKEN) {
    throw new ProblemError(
      'START-28',
      `SETUP_TOKEN must have at least ${String(SHORTEST_SETUP_TOKEN)} characters, because whoever has ` +
        'it can make themselves the admin. Leave it out, and the app makes one and shows it in its log',
    );
  }
  // Counted as the check of what is typed does: by characters, and not by their places in memory.
  if (Array.from(code).length > LONGEST_SETUP_CODE) {
    throw new ProblemError(
      'START-28',
      `SETUP_TOKEN can have at most ${String(LONGEST_SETUP_CODE)} characters, because the page to make ` +
        'the first admin takes no more. Leave it out, and the app makes one and shows it in its log',
    );
  }
  return new Secret(code);
}

const HOUR_MS = 60 * 60_000;
const HOURS_IN_A_YEAR = 365 * 24;

function parseHours(env: Environment, name: string): number | undefined {
  const value = optional(env, name);
  if (value === undefined) return undefined;
  if (!/^[1-9][0-9]{0,3}$/.test(value) || Number(value) > HOURS_IN_A_YEAR) {
    throw new ProblemError(
      'START-29',
      `${name} must be a whole number of hours from 1 to ${String(HOURS_IN_A_YEAR)}, without quotes`,
    );
  }
  return Number(value) * HOUR_MS;
}

/** More than any mailbox for private people takes, and still a number that somebody can mean. */
const MOST_LETTERS_A_DAY = 500;

function parseLettersADay(value: string | undefined): number {
  if (value === undefined) return LETTERS_A_DAY;
  if (!/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > MOST_LETTERS_A_DAY) {
    throw new ProblemError(
      'START-32',
      `LETTERS_A_DAY must be a whole number from 1 to ${String(MOST_LETTERS_A_DAY)}, without quotes. ` +
        `Leave it out for ${String(LETTERS_A_DAY)}`,
    );
  }
  return Number(value);
}

/** Nothing is guessed from a value that is not clear, because what has been removed does not come back. */
function parseAuditDays(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^[1-9][0-9]*$/.test(value) || !isKeptFor(Number(value))) {
    throw new ProblemError(
      'START-38',
      'AUDIT_KEPT_FOR_DAYS must be a whole number of days from 7 to 36500, without quotes. Leave it ' +
        'out to keep all entries of the audit trail',
    );
  }
  return Number(value);
}

/**
 * Where a day begins at midnight. A `TZ` that this program does not know stops nothing: the zone of the
 * system counts then, which is what every other program here goes by.
 */
function timeZoneOf(env: Environment): string {
  const ofSystem = new Intl.DateTimeFormat('en').resolvedOptions().timeZone;
  return [optional(env, 'TZ')?.replace(/^:/, ''), ofSystem].find(isTimeZone) ?? 'UTC';
}

function isTimeZone(name: string | undefined): name is string {
  if (name === undefined) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

function parseListenAddress(value: string): string {
  if (isIP(value) === 0) {
    throw new ProblemError(
      'START-06',
      'LISTEN_ADDRESS must be the IP address of an interface, such as 127.0.0.1, or 0.0.0.0 for ' +
        'every interface. It takes no name, port, brackets or quotes',
    );
  }
  return value;
}

function parsePort(value: string): number {
  if (!/^[1-9][0-9]{0,4}$/.test(value) || Number(value) > 65_535) {
    throw new ProblemError(
      'START-07',
      'PORT must be a whole number from 1 to 65535, without quotes',
    );
  }
  return Number(value);
}

function parseTrustedProxies(value: string | undefined): readonly AddressRange[] {
  if (value === undefined) return [];
  const ranges = value.split(',').map((entry, index) => {
    const range = parseRange(entry.trim());
    const name = `Entry ${String(index + 1)} of TRUSTED_PROXIES`;
    if (range === 'not a range') {
      throw new ProblemError(
        'START-08',
        `${name} is not an IP address or range, such as 172.20.0.2 or 10.0.0.0/24. Entries are ` +
          'separated by commas, without quotes. It takes no names of hosts or containers',
      );
    }
    // Not guessed: 172.20.0.2/16 can be meant as one address or as 65,536 of them.
    if (range === 'not its first address') {
      throw new ProblemError(
        'START-08',
        `${name} is a range, but the address in it is not the first one of that range. To name ` +
          'only that address, leave out the slash and the number. To name the whole range, write ' +
          'its first address',
      );
    }
    return range;
  });
  if (coverEverybody(ranges)) {
    throw new ProblemError(
      'START-08',
      'TRUSTED_PROXIES covers every address that a visitor can have over IPv4 or over IPv6, so ' +
        'anybody could pretend to be somebody else. Name only the reverse proxy',
    );
  }
  return ranges;
}

/** Empty or only spaces is "not set": a compose file passes on a variable that has no value so. */
function optional(env: Environment, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === '' ? undefined : value;
}

function required(env: Environment, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new ProblemError('START-01', `${name} is required`);
  }
  return value;
}

/** The settings that hold a secret, in words for a message. */
const SECRETS = {
  SECRET_KEY: 'the key',
  DATABASE_URL: 'the address of the database',
  SETUP_TOKEN: 'the code for the first admin',
  OIDC_CLIENT_SECRET: 'the secret for the sign-in service',
} as const;
type SecretName = keyof typeof SECRETS;

interface Sources {
  readonly env: Environment;
  readonly readFile: FileReader;
  readonly jobIsolation: JobIsolation;
}

function secret(sources: Sources, name: SecretName): string {
  const value = optionalSecret(sources, name);
  if (value === undefined) {
    throw new ProblemError('START-01', `${name} or ${name}_FILE is required`);
  }
  return value;
}

/**
 * The variable itself wins when both are set.
 *
 * With weaker protection a job could read the file, so it is refused then, also beside the variable. This
 * does not depend on what the system can do, so the answer is the same at every start.
 */
function optionalSecret(
  { env, readFile, jobIsolation }: Sources,
  name: SecretName,
): string | undefined {
  const file = unlessEmpty(env[`${name}_FILE`]);
  const canJobsRead = file !== undefined && jobIsolation === 'weaker';
  // Only the address itself shows whether it is one of Postgres. That of a SQLite file holds no secret.
  if (canJobsRead && name !== 'DATABASE_URL') throw readableByJobs(name);
  const value =
    unlessEmpty(env[name]) ??
    (file === undefined ? undefined : readSecretFile(name, file, readFile));
  if (canJobsRead && /^\s*postgres(ql)?:/i.test(value ?? '')) throw readableByJobs(name);
  return value;
}

const unlessEmpty = (value: string | undefined) => (value === '' ? undefined : value);

function readableByJobs(name: SecretName): ProblemError {
  const what = SECRETS[name];
  return new ProblemError(
    'START-23',
    `JOB_ISOLATION is weaker, so a job could read the file with ${what}. Put it into the variable ` +
      `${name} itself, without ${name}_FILE. The troubleshooting page says how to do that without ` +
      `losing it. Whoever manages Docker on this computer can then see ${what}`,
  );
}

function readSecretFile(name: SecretName, file: string, readFile: FileReader): string {
  let code: string;
  try {
    return readFile(file);
  } catch (error) {
    code = errorCode(error);
  }
  // The system's own error repeats the path, so it is neither quoted nor kept as the `cause`.
  throw new ProblemError('START-02', `The file named by ${name}_FILE cannot be read (${code})`);
}

function errorCode(error: unknown): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return 'unknown reason';
}

function defaultReader(path: string): string {
  return readFileSync(path, 'utf8');
}
