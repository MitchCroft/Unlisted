import lockFile from '../../../../upstream.lock.json' with { type: 'json' };

/** The one upstream release the app is built with, from `upstream.lock.json` at the root. */
export interface UpstreamLock {
  readonly package: string;
  /** The full post-release string. Upstream's own VERSION in git stays 1.0.0, so nothing shorter will do. */
  readonly version: string;
  readonly wheel: { readonly filename: string; readonly sha256: string };
}

const PACKAGE = 'fuck-data-brokers';

/** Checks a lock file strictly, so a mistake in it stops the build instead of loosening the pin. */
export function parseUpstreamLock(value: unknown): UpstreamLock {
  const lock = record(value, 'the file');
  const wheel = record(lock['wheel'], 'wheel');
  if (lock['package'] !== PACKAGE) throw invalid(`package must be ${PACKAGE}`);

  const version = text(lock['version'], 'version');
  if (!/^\d+(\.\d+)*\.post\d+$/.test(version)) {
    throw invalid('version must be one full post-release string');
  }
  const filename = text(wheel['filename'], 'wheel.filename');
  if (filename !== `fuck_data_brokers-${version}-py3-none-any.whl`) {
    throw invalid('wheel.filename must name the wheel of the pinned version');
  }
  const sha256 = text(wheel['sha256'], 'wheel.sha256');
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw invalid('wheel.sha256 must be 64 lower-case hexadecimal digits');
  }
  return { package: PACKAGE, version, wheel: { filename, sha256 } };
}

export const UPSTREAM_LOCK = parseUpstreamLock(lockFile);

/** One line for a pip requirements file. With `--require-hashes`, pip refuses any other file. */
export function pipRequirement(lock: UpstreamLock): string {
  return `${lock.package}==${lock.version} --hash=sha256:${lock.wheel.sha256}`;
}

function record(value: unknown, name: string): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null) throw invalid(`${name} must be an object`);
  return value as Readonly<Record<string, unknown>>;
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string') throw invalid(`${name} must be text`);
  return value;
}

function invalid(problem: string): Error {
  return new Error(`upstream.lock.json is not valid: ${problem}`);
}
