import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Clock, Logger } from '@unlisted/core';
import type Database from 'better-sqlite3';

/** The owner's decision in issue #61: at most this many copies, and none older than this. */
const COPIES_TO_KEEP = 3;
const DAYS_TO_KEEP = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const BACKUP_SUFFIX = '.before-migration';
const PARTIAL_SUFFIX = `${BACKUP_SUFFIX}.partial`;

/**
 * The whole of a copy's name after the name of its database. Anything looser would also match the
 * copies of a neighbour: `u.db.old` starts with `u.db.` too.
 */
const COPY = /^\.v(0|[1-9]\d*)\.(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.before-migration$/;

/** SQLite adds its own suffix to the journal of a copy it is writing. The first copies had no version. */
const PARTIAL =
  /^(?:\.v\d+)?\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.before-migration\.partial(?:-journal|-wal|-shm)?$/;

interface Copy {
  readonly file: string;
  readonly version: number;
  readonly takenAt: number;
}

export const backupFolder = (path: string): string => join(dirname(path), 'backups');

/** The names in the folder that belong to this database, without the database's name in front. */
function filesOf(path: string): { file: string; rest: string }[] {
  const folder = backupFolder(path);
  const database = basename(path);
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.startsWith(database))
    .map(({ name }) => ({ file: join(folder, name), rest: name.slice(database.length) }));
}

/** The finished copies of this database, newest first by the time in the name. */
function copiesOf(path: string): Copy[] {
  return filesOf(path)
    .flatMap(({ file, rest }) => {
      const [, version = '', stamp = ''] = COPY.exec(rest) ?? [];
      const time = stamp.replace(/T(\d\d)-(\d\d)-(\d\d)-/, 'T$1:$2:$3.');
      const takenAt = Date.parse(time);
      // JavaScript may read 31 February as a day in March. The app never writes such a name.
      if (Number.isNaN(takenAt) || new Date(takenAt).toISOString() !== time) return [];
      return [{ file, version: Number(version), takenAt }];
    })
    .sort((a, b) => b.takenAt - a.takenAt);
}

/**
 * Makes sure `backups/` beside the database holds a complete copy of it as it is now, named after
 * the version it holds. The copy gets its final name only when it is finished, and an existing backup
 * is never replaced. The caller holds the start lock, so no other process can take the name in
 * between.
 *
 * When an earlier start already made the same copy, that one is used, so that a migration which fails
 * at every restart does not fill the disk. The only sure sign that nothing has changed is that a
 * fresh copy is the same byte for byte, which also shows that the earlier one is not damaged.
 */
export function backUp(
  client: Database.Database,
  path: string,
  version: number,
  { clock, logger }: { readonly clock: Clock; readonly logger?: Logger | undefined },
): string {
  const stamp = clock.now().toISOString().replace(/[:.]/g, '-');
  const name = join(backupFolder(path), `${basename(path)}.v${String(version)}.${stamp}`);
  const file = `${name}${BACKUP_SUFFIX}`;
  const partial = `${name}${PARTIAL_SUFFIX}`;
  createOwnerOnly(partial);
  try {
    client.prepare('VACUUM INTO ?').run(partial);
    const same = copiesOf(path).find(
      (copy) => copy.version === version && haveSameContent(copy.file, partial),
    );
    if (same !== undefined) {
      discard(partial, logger);
      return same.file;
    }
    if (existsSync(file)) throw new Error(`The backup ${file} already exists`);
    flushToDisk(partial);
    renameSync(partial, file);
  } catch (error) {
    discard(partial, logger);
    throw error;
  }
  return file;
}

/** Removes a copy this start was writing, wherever `backups` leads, so that failures cannot add up. */
function discard(partial: string, logger: Logger | undefined): void {
  unlinkEach([partial, `${partial}-journal`].filter(existsSync), logger);
}

/** A start that was cut off leaves part of a copy, which holds personal data and helps nobody. */
export function removeUnfinishedBackups(path: string, logger: Logger | undefined): void {
  removeFiles(path, logger, () =>
    filesOf(path)
      .filter(({ rest }) => PARTIAL.test(rest))
      .map(({ file }) => file),
  );
}

/**
 * Removes the copies that are no longer needed. Only for a start that has succeeded: after a failed
 * one, any of them may be what the operator needs.
 *
 * The newest copy always stays, whatever its age, and so does the one this start relied on. A copy
 * dated in the future is left alone and not counted, because either its date or the clock is wrong
 * and its age cannot be known.
 */
export function removeOldBackups(
  path: string,
  {
    clock,
    logger,
    justUsed,
  }: {
    readonly clock: Clock;
    readonly logger?: Logger | undefined;
    readonly justUsed: string | undefined;
  },
): void {
  const now = clock.now().getTime();
  const removed = removeFiles(path, logger, () => {
    const datable = copiesOf(path).filter(({ takenAt }) => takenAt <= now);
    const needed = datable.filter(({ file }, place) => place === 0 || file === justUsed);
    const others = datable.filter((copy) => !needed.includes(copy));
    return others
      .filter(
        ({ takenAt }, place) =>
          needed.length + place >= COPIES_TO_KEEP || now - takenAt > DAYS_TO_KEEP * DAY_MS,
      )
      .map(({ file }) => file);
  });
  if (removed > 0) logger?.info('Removed old copies of the database', { removed });
}

/**
 * Removes the files `choose` names from the database's own folder and returns how many went. When
 * `backups` is a link, nothing in the folder it leads to is touched.
 */
function removeFiles(
  path: string,
  logger: Logger | undefined,
  choose: () => readonly string[],
): number {
  try {
    const folder = lstatSync(backupFolder(path), { throwIfNoEntry: false });
    if (folder === undefined) return 0;
    if (!folder.isDirectory()) {
      logger?.warn(
        'Old copies of the database are not removed, because "backups" beside it is not a real folder',
      );
      return 0;
    }
    return unlinkEach(choose(), logger);
  } catch (error) {
    logFailure(error, logger);
    return 0;
  }
}

function unlinkEach(files: readonly string[], logger: Logger | undefined): number {
  let removed = 0;
  for (const file of files) {
    try {
      // Removes a link itself, never what it leads to, and refuses a folder.
      unlinkSync(file);
      removed += 1;
    } catch (error) {
      logFailure(error, logger);
    }
  }
  return removed;
}

/**
 * Logged and never thrown, because a copy too many is no reason to keep the app from starting. The
 * log gets the error's code only: its message holds the path.
 */
function logFailure(error: unknown, logger: Logger | undefined): void {
  const code = error instanceof Error && 'code' in error ? error.code : 'unknown';
  logger?.warn('Could not remove an old or unfinished copy of the database', { code });
}

/** False when either cannot be read, so that the caller makes a copy of its own. */
function haveSameContent(one: string, other: string): boolean {
  const handles: number[] = [];
  try {
    if (statSync(one).size !== statSync(other).size) return false;
    const [a, b] = [openSync(one, 'r'), openSync(other, 'r')];
    handles.push(a, b);
    const left = Buffer.alloc(1024 * 1024);
    const right = Buffer.alloc(left.length);
    for (;;) {
      const length = readSync(a, left);
      if (readSync(b, right) !== length) return false;
      if (length === 0) return true;
      if (!left.subarray(0, length).equals(right.subarray(0, length))) return false;
    }
  } catch {
    return false;
  } finally {
    for (const handle of handles) closeSync(handle);
  }
}

/** The database holds personal data, so nobody but the app's own user may read it or its copies. */
export function createOwnerOnly(file: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  closeSync(openSync(file, 'a', 0o600));
}

function flushToDisk(file: string): void {
  const handle = openSync(file, 'r+');
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}
