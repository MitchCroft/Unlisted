import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { ProblemError } from '@unlisted/core';
import { coverEverybody, parseRange, type AddressRange } from './config-addresses.js';

/** The environment variables from docs/design.md, Deployment and packaging, Configuration. */
export interface AppConfig {
  /** The address that people open: scheme, host name and port, without a slash at the end. */
  readonly baseUrl: string;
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
}

export type Environment = Readonly<Record<string, string | undefined>>;
export type FileReader = (path: string) => string;

/**
 * Reads configuration from the environment. Every secret is also accepted as a file path through
 * a `_FILE` variable, so it never has to sit in a compose file. The file reader is injected so tests
 * need no real files.
 */
export function loadConfig(env: Environment, readFile: FileReader = defaultReader): AppConfig {
  const keyText = secret(env, 'SECRET_KEY', readFile);
  const masterKey = Buffer.from(keyText.trim(), 'base64');
  if (masterKey.length !== 32) {
    throw new ProblemError('START-03', 'SECRET_KEY must be 32 bytes, base64 encoded');
  }
  const level = optional(env, 'LOG_LEVEL') ?? 'info';
  if (level !== 'debug' && level !== 'info' && level !== 'warn' && level !== 'error') {
    throw new ProblemError('START-04', 'LOG_LEVEL must be debug, info, warn or error');
  }
  return {
    baseUrl: parseBaseUrl(required(env, 'BASE_URL')),
    dataRoot: required(env, 'DATA_ROOT'),
    masterKey,
    // Set but empty stays empty, so the start fails instead of quietly using a new, empty database.
    databaseUrl:
      optionalSecret(env, 'DATABASE_URL', readFile)?.trim() ??
      env['DATABASE_URL'] ??
      'sqlite:./data/unlisted.db',
    logLevel: level,
    listenAddress: parseListenAddress(optional(env, 'LISTEN_ADDRESS') ?? '0.0.0.0'),
    port: parsePort(optional(env, 'PORT') ?? '3000'),
    trustedProxies: parseTrustedProxies(optional(env, 'TRUSTED_PROXIES')),
  };
}

/** Whether it is `https` or `localhost` is for the sign-in to check (#74). */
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

function secret(env: Environment, name: string, readFile: FileReader): string {
  const value = optionalSecret(env, name, readFile);
  if (value === undefined) {
    throw new ProblemError('START-01', `${name} or ${name}_FILE is required`);
  }
  return value;
}

/** The variable itself wins when both are set. */
function optionalSecret(env: Environment, name: string, readFile: FileReader): string | undefined {
  const direct = env[name];
  if (direct !== undefined && direct !== '') return direct;
  const file = env[`${name}_FILE`];
  if (file === undefined || file === '') return undefined;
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
