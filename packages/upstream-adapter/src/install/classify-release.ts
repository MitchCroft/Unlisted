import { createHash } from 'node:crypto';
import { parseHeaders, type Headers } from './parse-headers.js';
import type { WheelFiles } from './read-wheel.js';
import { FULL_UPSTREAM_VERSION, UPSTREAM_PACKAGE } from './upstream-lock.js';

export interface FileChange {
  /** The path in the wheel, with the version left out of the `.dist-info` folder's name. */
  readonly path: string;
  readonly change: 'added' | 'removed' | 'modified';
  readonly category: 'data' | 'code';
}

export interface ReleaseClassification {
  /** `code` needs a person to read the difference. `data-only` does not. */
  readonly kind: 'data-only' | 'code';
  readonly from: string;
  readonly to: string;
  readonly changes: readonly FileChange[];
}

const STAMPED_FILE = 'fuck_data_brokers/__init__.py';
const DATA_FILE = /^fuck_data_brokers\/data\/.+\.json$/;
const METADATA = /^[^/]+\.dist-info\/METADATA$/;

/**
 * Compares a candidate upstream wheel with the pinned one (docs/upstream/versioning.md). Only JSON
 * files in the package's data folder count as data. Everything else counts as code, so an
 * unexpected file is read by a person rather than let through. A wheel that contradicts itself, or
 * is not newer than the pinned one, is refused with an error.
 *
 * Every release stamps its own version into `__init__.py` and the package metadata. Those stamps
 * are set aside first; without that, no release would ever be data-only.
 */
export function classifyRelease(pinned: WheelFiles, candidate: WheelFiles): ReleaseClassification {
  const from = versionOf(pinned);
  const to = versionOf(candidate);
  if (!isNewer(to, from)) throw invalid(`${to} is not newer than the pinned ${from}`);
  const before = withoutStamps(pinned, from);
  const after = withoutStamps(candidate, to);
  const stamped = isStamped(pinned, from) && isStamped(candidate, to);

  const changes: FileChange[] = [];
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const old = before.get(path);
    const current = after.get(path);
    const same = old !== undefined && current !== undefined && old.equals(current);
    if (same && (stamped || path !== STAMPED_FILE)) continue;
    changes.push({
      path,
      change: old === undefined ? 'added' : current === undefined ? 'removed' : 'modified',
      category: DATA_FILE.test(path) ? 'data' : 'code',
    });
  }
  const kind = changes.every((change) => change.category === 'data') ? 'data-only' : 'code';
  return { kind, from, to, changes };
}

/** Reads the version, and checks that the wheel says it once and agrees with itself. */
function versionOf(files: WheelFiles): string {
  const [path, ...others] = [...files.keys()].filter((name) => METADATA.test(name));
  if (path === undefined || others.length > 0) {
    throw invalid('the wheel must hold exactly one METADATA file');
  }
  const { fields } = headersOf(path, files.get(path) ?? Buffer.alloc(0));
  if (only(fields, 'name') !== UPSTREAM_PACKAGE) {
    throw invalid(`the wheel is not ${UPSTREAM_PACKAGE}`);
  }
  // Checked before anything is set aside, so that a stamp can never hold anything but a version.
  const version = only(fields, 'version');
  if (!FULL_UPSTREAM_VERSION.test(version)) {
    throw invalid('the version is not one full post-release string');
  }
  if (path !== `${distInfo(version)}/METADATA`) {
    throw invalid('the wheel gives two different versions');
  }
  checkRecord(files, `${distInfo(version)}/RECORD`);
  return version;
}

/**
 * RECORD differs in every release, so it is set aside too. pip keeps it and later uninstalls what
 * it names, so it must first be exactly the list of the wheel's own files and their hashes.
 */
function checkRecord(files: WheelFiles, recordPath: string): void {
  const expected = [...files].map(([path, content]) => {
    if (path === recordPath) return `${path},,`;
    const hash = createHash('sha256').update(content).digest('base64url');
    return `${path},sha256=${hash},${String(content.length)}`;
  });
  const lines = files.get(recordPath)?.toString('latin1').split('\n') ?? [];
  if (lines.pop() !== '' || lines.sort().join('\n') !== expected.sort().join('\n')) {
    throw invalid('RECORD is not a true list of the files in the wheel');
  }
}

function stampOf(version: string): string {
  return `\nVERSION = '${version}'\n`;
}

function isStamped(files: WheelFiles, version: string): boolean {
  return files.get(STAMPED_FILE)?.includes(stampOf(version)) ?? false;
}

/** The files that matter, with everything that differs between any two releases taken out. */
function withoutStamps(files: WheelFiles, version: string): WheelFiles {
  const result = new Map<string, Buffer>();
  const prefix = `${distInfo(version)}/`;
  for (const [path, content] of files) {
    // This folder name stands for the real one below, so a wheel may not use it itself.
    if (path.startsWith('.dist-info/')) throw invalid('the wheel holds a folder without a name');
    if (path === STAMPED_FILE) {
      // Only the exact stamp of this wheel's own version is taken out, and only once.
      const text = content.toString('latin1').replace(stampOf(version), '\nVERSION\n');
      result.set(path, Buffer.from(text, 'latin1'));
    } else if (path.startsWith(prefix)) {
      const name = path.slice(prefix.length);
      const kept = distInfoContent(name, path, content);
      if (kept !== undefined) result.set(`.dist-info/${name}`, kept);
    } else {
      result.set(path, content);
    }
  }
  return result;
}

function distInfoContent(name: string, path: string, content: Buffer): Buffer | undefined {
  // Checked in full by checkRecord.
  if (name === 'RECORD') return undefined;
  // The fields name dependencies, so all but the version are compared. The body is the read-me.
  if (name === 'METADATA') return withoutField(headersOf(path, content).fields, 'version');
  // The build tool's own version is not part of what runs.
  if (name === 'WHEEL') {
    const { fields, body } = headersOf(path, content);
    return Buffer.concat([withoutField(fields, 'generator'), Buffer.from(body)]);
  }
  return content;
}

/** Everything but one field, which must be there exactly once. */
function withoutField(fields: Headers['fields'], name: string): Buffer {
  only(fields, name);
  return Buffer.from(JSON.stringify(fields.filter((field) => field.name !== name)));
}

function only(fields: Headers['fields'], name: string): string {
  const [field, ...others] = fields.filter((candidate) => candidate.name === name);
  if (field === undefined || others.length > 0) {
    throw invalid(`the wheel must give its ${name} exactly once`);
  }
  return field.value;
}

function headersOf(path: string, content: Buffer): Headers {
  const headers = parseHeaders(content);
  if (headers === undefined) throw invalid(`${path} is not a plain list of headers`);
  return headers;
}

/** Compares two checked versions: the release numbers first, then the post number. */
function isNewer(version: string, than: string): boolean {
  const [release, post] = numbersOf(version);
  const [otherRelease, otherPost] = numbersOf(than);
  for (let index = 0; index < Math.max(release.length, otherRelease.length); index += 1) {
    const [a, b] = [release[index] ?? 0n, otherRelease[index] ?? 0n];
    if (a !== b) return a > b;
  }
  return post > otherPost;
}

function numbersOf(version: string): readonly [readonly bigint[], bigint] {
  const [release = '', post = ''] = version.split('.post');
  return [release.split('.').map(BigInt), BigInt(post)];
}

function distInfo(version: string): string {
  return `fuck_data_brokers-${version}.dist-info`;
}

function invalid(problem: string): Error {
  return new Error(`Cannot classify the release: ${problem}`);
}
