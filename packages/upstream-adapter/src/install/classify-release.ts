import type { WheelFiles } from './read-wheel.js';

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

const PACKAGE = 'fuck-data-brokers';
const DATA_FILE = /^fuck_data_brokers\/data\/.+\.json$/;
const METADATA = /^[^/]+\.dist-info\/METADATA$/;

/**
 * Compares a candidate upstream wheel with the pinned one (docs/upstream/versioning.md). Only JSON
 * files in the package's data folder count as data. Everything else counts as code, so an
 * unexpected file is read by a person rather than let through.
 *
 * Every release stamps its own version into `__init__.py` and the package metadata. Those stamps
 * are set aside first; without that, no release would ever be data-only.
 */
export function classifyRelease(pinned: WheelFiles, candidate: WheelFiles): ReleaseClassification {
  const from = versionOf(pinned);
  const to = versionOf(candidate);
  const before = withoutStamps(pinned, from);
  const after = withoutStamps(candidate, to);

  const changes: FileChange[] = [];
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const old = before.get(path);
    const current = after.get(path);
    if (old !== undefined && current !== undefined && old.equals(current)) continue;
    changes.push({
      path,
      change: old === undefined ? 'added' : current === undefined ? 'removed' : 'modified',
      category: DATA_FILE.test(path) ? 'data' : 'code',
    });
  }
  const kind = changes.every((change) => change.category === 'data') ? 'data-only' : 'code';
  return { kind, from, to, changes };
}

function versionOf(files: WheelFiles): string {
  const [path, ...others] = [...files.keys()].filter((name) => METADATA.test(name));
  if (path === undefined || others.length > 0) {
    throw invalid('the wheel must hold exactly one METADATA file');
  }
  const headers = headersOf(files.get(path)?.toString('utf8') ?? '');
  if (!headers.includes(`Name: ${PACKAGE}`)) throw invalid(`the wheel is not ${PACKAGE}`);
  const version = headers.find((line) => line.startsWith('Version: '))?.slice('Version: '.length);
  if (version === undefined || path !== `${distInfo(version)}/METADATA`) {
    throw invalid('the wheel does not agree with itself about its version');
  }
  return version;
}

/** The files that matter, with everything that differs between any two releases taken out. */
function withoutStamps(files: WheelFiles, version: string): WheelFiles {
  const result = new Map<string, Buffer>();
  const prefix = `${distInfo(version)}/`;
  for (const [path, content] of files) {
    // This folder name stands for the real one below, so a wheel may not use it itself.
    if (path.startsWith('.dist-info/')) throw invalid('the wheel holds a folder without a name');
    if (path === 'fuck_data_brokers/__init__.py') {
      // Only the exact stamp of this wheel's own version is taken out, and only once.
      const text = content.toString('latin1').replace(`\nVERSION = '${version}'\n`, '\nVERSION\n');
      result.set(path, Buffer.from(text, 'latin1'));
    } else if (path.startsWith(prefix)) {
      const name = path.slice(prefix.length);
      const kept = distInfoContent(name, content, version);
      if (kept !== undefined) result.set(`.dist-info/${name}`, kept);
    } else {
      result.set(path, content);
    }
  }
  return result;
}

function distInfoContent(name: string, content: Buffer, version: string): Buffer | undefined {
  // RECORD lists the hashes of the other files, which are compared directly.
  if (name === 'RECORD') return undefined;
  // The headers name dependencies. The text below them is the read-me.
  if (name === 'METADATA') {
    return withoutLines(headersOf(content.toString('utf8')), `Version: ${version}`);
  }
  // The build tool's own version is not part of what runs.
  if (name === 'WHEEL') return withoutLines(content.toString('utf8').split('\n'), 'Generator: ');
  return content;
}

function withoutLines(lines: readonly string[], prefix: string): Buffer {
  return Buffer.from(lines.filter((line) => !line.startsWith(prefix)).join('\n'));
}

function headersOf(metadata: string): readonly string[] {
  return (metadata.split('\n\n', 1)[0] ?? '').split('\n');
}

function distInfo(version: string): string {
  return `fuck_data_brokers-${version}.dist-info`;
}

function invalid(problem: string): Error {
  return new Error(`Cannot classify the release: ${problem}`);
}
