import { readFileSync } from 'node:fs';

/** The environment variables from docs/design.md, Deployment and packaging, Configuration. */
export interface AppConfig {
  readonly baseUrl: string;
  readonly dataRoot: string;
  readonly masterKey: Buffer;
  readonly databaseUrl: string;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  readonly port: number;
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
    throw new Error('SECRET_KEY must be 32 bytes, base64 encoded');
  }
  const level = env['LOG_LEVEL'] ?? 'info';
  if (level !== 'debug' && level !== 'info' && level !== 'warn' && level !== 'error') {
    throw new Error('LOG_LEVEL must be debug, info, warn or error');
  }
  return {
    baseUrl: required(env, 'BASE_URL'),
    dataRoot: required(env, 'DATA_ROOT'),
    masterKey,
    // Set but empty stays empty, so the start fails instead of quietly using a new, empty database.
    databaseUrl:
      optionalSecret(env, 'DATABASE_URL', readFile)?.trim() ??
      env['DATABASE_URL'] ??
      'sqlite:./data/unlisted.db',
    logLevel: level,
    port: Number(env['PORT'] ?? '3000'),
  };
}

function required(env: Environment, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') throw new Error(`${name} is required`);
  return value;
}

function secret(env: Environment, name: string, readFile: FileReader): string {
  const value = optionalSecret(env, name, readFile);
  if (value === undefined) throw new Error(`${name} or ${name}_FILE is required`);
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
  throw new Error(`The file named by ${name}_FILE cannot be read (${code})`);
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
