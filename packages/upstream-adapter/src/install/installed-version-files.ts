import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { codeOf } from '../state/state-file.js';

/** The message says what is wrong, as a part of a sentence. It holds no path of this server. */
export class InstallationProblem extends Error {
  constructor(
    message: string,
    /** A sentence without its full stop. */
    readonly whatToDo = 'Install it again, into an empty folder',
  ) {
    super(message);
  }
}

/**
 * The largest one, the list of companies, has 458 KB. If a release ever has a larger one, the tests that
 * run on the pinned release fail before the app gets that release.
 */
const MAX_FILE_BYTES = 1024 * 1024;

/** Reads one file of the installation. `path` starts at the folder of the installation. */
export async function readInstalledFile(folder: string, path: string): Promise<Buffer> {
  try {
    return await readOrdinaryFile(join(folder, path), nameOf(path));
  } catch (error) {
    throw withoutPath(error, nameOf(path));
  }
}

async function readOrdinaryFile(absolute: string, name: string): Promise<Buffer> {
  // Refuses a link, and does not wait for a writer when the file is a named pipe.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(absolute, flags);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile()) throw new InstallationProblem(`${name} is not an ordinary file`);
    // `end` is included, so this reads one byte more than is allowed and never the rest.
    const stream = file.createReadStream({ end: MAX_FILE_BYTES, autoClose: false });
    const content = await buffer(stream);
    if (content.length > MAX_FILE_BYTES) throw new InstallationProblem(`${name} is too large`);
    const after = await file.stat({ bigint: true });
    if (after.ctimeNs !== before.ctimeNs || after.size !== BigInt(content.length)) {
      throw new InstallationProblem(`${name} changed while it was read`);
    }
    return content;
  } finally {
    await file.close();
  }
}

/** The system's own errors repeat the whole path, so only their code goes on. */
export function withoutPath(error: unknown, what: string): unknown {
  const code = codeOf(error);
  if (code === undefined) return error;
  const problem = `${what} cannot be read (${code})`;
  if (code !== 'EACCES') return new InstallationProblem(problem);
  // Installed in the same way again, it would be closed again.
  return new InstallationProblem(
    problem,
    'Let the user that the app runs as read the folder of the installation and everything in it',
  );
}

/**
 * Compares the files of the installation with `RECORD`, the list that pip and uv write when they install.
 * It throws at the first one that is missing, is not an ordinary file or has other content, and at a file
 * among the code that the list does not have: Python can take that one in place of a listed one.
 *
 * What it does not look at:
 *
 * - The start script. Jobs do not use it, and pip lists it in a place where it is not.
 * - `__pycache__`, where Python keeps compiled code. pip lists those files without a hash, and Python
 *   makes more of them. Jobs do not use them: see `pycache_prefix` in launcher.py.
 * - A name that is somewhere else. No such name is opened: the list is damaged then.
 *
 * It finds an installation that is damaged or mixed. It cannot help against somebody who changes the list
 * as well.
 */
export async function compareWithList(
  folder: string,
  codeFolder: string,
  versionFiles: string,
): Promise<void> {
  const list = readList(await readInstalledFile(folder, `${versionFiles}/RECORD`), [
    codeFolder,
    versionFiles,
  ]);
  if (list === undefined) {
    throw new InstallationProblem('the list of its files, RECORD, is damaged');
  }
  const code = await filesIn(folder, codeFolder);
  for (const path of code.keys()) {
    if (!list.has(path)) {
      throw new InstallationProblem(`${nameOf(path)} was not installed with it`);
    }
  }
  const found = new Map([...code, ...(await filesIn(folder, versionFiles))]);
  for (const [path, expected] of list) {
    const isOrdinary = found.get(path);
    if (isOrdinary === undefined) throw new InstallationProblem(`${nameOf(path)} is missing`);
    if (!isOrdinary) throw new InstallationProblem(`${nameOf(path)} is not an ordinary file`);
    if (expected === 'not known') continue;
    const content = await readInstalledFile(folder, path);
    const hash = createHash('sha256').update(content).digest('base64url');
    if (content.length !== expected.size || hash !== expected.hash) {
      throw new InstallationProblem(`${nameOf(path)} is not the file that was installed`);
    }
  }
}

const COMPILED = '__pycache__';

/** The list says nothing about its own content. */
type Listed = 'not known' | { readonly hash: string; readonly size: number };

/**
 * Reads the list strictly, and gives undefined when it is anything else than what pip and uv write for
 * upstream. Only names in the two folders of the installation come out of it.
 */
function readList(
  content: Buffer,
  folders: readonly [code: string, versionFiles: string],
): ReadonlyMap<string, Listed> | undefined {
  // A character that is not ASCII becomes one that no name may have.
  const lines = content.toString('latin1').split('\n');
  if (lines.pop() !== '') return undefined;
  const list = new Map<string, Listed>();
  for (const line of lines) {
    // pip ends a line with two characters, uv with one.
    const fields = line.replace(/\r$/, '').split(',');
    if (fields.length !== 3) return undefined;
    const [path = '', hash = '', size = ''] = fields;
    if (/^(\.\.\/)*bin\/[\w.-]+$/.test(path)) continue;
    const parts = path.split('/');
    const isPlain = parts.every((part) => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..');
    if (!isPlain || parts.length === 1 || !folders.includes(parts[0] ?? '')) return undefined;
    if (parts.includes(COMPILED)) continue;
    if (list.has(path)) return undefined;
    if (path === `${folders[1]}/RECORD`) list.set(path, 'not known');
    else if (/^sha256=[\w-]{43}$/.test(hash) && /^\d{1,9}$/.test(size)) {
      list.set(path, { hash: hash.slice('sha256='.length), size: Number(size) });
    } else return undefined;
  }
  return list.size === 0 ? undefined : list;
}

/** Everything in a folder but folders and compiled code, by path, and whether it is an ordinary file. */
async function filesIn(root: string, folder: string): Promise<Map<string, boolean>> {
  const files = new Map<string, boolean>();
  const folders = [folder];
  for (const path of folders) {
    let entries;
    try {
      entries = await readdir(join(root, path), { withFileTypes: true });
    } catch (error) {
      throw withoutPath(error, nameOf(path));
    }
    for (const entry of entries) {
      if (entry.name === COMPILED) continue;
      // A link to a folder is not a folder here.
      if (entry.isDirectory()) folders.push(`${path}/${entry.name}`);
      else files.set(`${path}/${entry.name}`, entry.isFile());
    }
  }
  return files;
}

/** Upstream has only plain and short names. Any other can hold anything, so it is left out. */
const nameOf = (path: string): string =>
  /^[\w./-]{1,200}$/.test(path) ? path : 'a file in its folder';
