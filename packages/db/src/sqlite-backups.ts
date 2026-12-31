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
import { constants } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  describeError,
  problemCodeOf,
  type Clock,
  type Logger,
  type ProblemCode,
} from '@unlisted/core';
import Database from 'better-sqlite3';

/** The owner's decision in issue #61: at most this many copies, and none older than this. */
const COPIES_TO_KEEP = 3;
const DAYS_TO_KEEP = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const NOT_REMOVED: ProblemCode = 'BACKUP-01';
const NOT_RELIABLE: ProblemCode = 'BACKUP-02';
const REFUSED_BY_DISK: ProblemCode = 'DISK-01';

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
 * Makes sure `backups/` beside the database holds a complete copy of it as it is now, and returns its
 * path once a power cut can no longer take it away, as far as the system can promise that.
 */
export function backUp(
  client: Database.Database,
  path: string,
  version: number,
  startedAt: Date,
  isSame: CompareCopies,
  logger: Logger | undefined,
): string {
  const file = makeOrFindCopy(client, path, version, startedAt, isSame, logger);
  // Without this, a power cut could keep the upgrade but give the copy its unfinished name back, and
  // the next start would remove it. Done for every copy and for both folders, however long they have
  // been there: the start that made them may have been cut off before it came to this.
  const folder = backupFolder(path);
  flushFolder(folder);
  flushFolder(dirname(folder));
  return file;
}

/**
 * The copy is named after the version it holds and the time this start will record for the upgrade.
 * It gets its final name only when it is finished, and an existing backup is never replaced. The
 * caller holds the start lock, so no other process can take the name in between.
 *
 * When an earlier start already made the same copy, that one is used, so that a migration which fails
 * at every restart does not fill the disk. The only sure sign that nothing has changed is that a
 * fresh copy is the same byte for byte, which also shows that the earlier one is not damaged.
 *
 * But not when a copy with other data has a later date: a later start would take that one for the
 * copy of this upgrade, and remove the one that was used.
 */
function makeOrFindCopy(
  client: Database.Database,
  path: string,
  version: number,
  startedAt: Date,
  isSame: CompareCopies,
  logger: Logger | undefined,
): string {
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
  const name = join(backupFolder(path), `${basename(path)}.v${String(version)}.${stamp}`);
  const file = `${name}${BACKUP_SUFFIX}`;
  const partial = `${name}${PARTIAL_SUFFIX}`;
  createOwnerOnly(partial);
  try {
    client.prepare('VACUUM INTO ?').run(partial);
    const earlier = lookAtCopies(path, isSame.named, logger).filter(
      (copy) => copy.version === version,
    );
    const fresh = { file: partial, version, takenAt: startedAt.getTime() };
    // The newest one that is the same, so any between it and now has other data.
    const same = earlier.find((copy) => isSame(fresh, copy));
    if (same !== undefined && !hasWholeCopyBetween(earlier, same, startedAt)) {
      discard(partial, logger);
      return same.file;
    }
    if (existsSync(file)) throw new Error(`The backup ${file} already exists`);
    // Opened for writing, because Windows cannot flush a file otherwise.
    flushToDisk(partial, 'r+');
    renameSync(partial, file);
  } catch (error) {
    discard(partial, logger);
    throw error;
  }
  return file;
}

/**
 * A copy dated after `startedAt` does not matter, because its date contradicts the time recorded for
 * the upgrade, and then every copy of the version stays. One that will not count later does not either.
 */
function hasWholeCopyBetween(copies: readonly SeenCopy[], from: Copy, startedAt: Date): boolean {
  return copies.some(
    ({ version, takenAt, holds }) =>
      takenAt > from.takenAt && takenAt <= startedAt.getTime() && holds === version,
  );
}

/** Removes a copy this start was writing, wherever `backups` leads, so that failures cannot add up. */
function discard(partial: string, logger: Logger | undefined): void {
  unlinkEach([partial, `${partial}-journal`].filter(existsSync), logger);
}

/** A start that was cut off leaves part of a copy, which holds personal data and helps nobody. */
export function removeUnfinishedBackups(path: string, logger: Logger | undefined): void {
  const choose = (): string[] =>
    filesOf(path)
      .filter(({ rest }) => PARTIAL.test(rest))
      .map(({ file }) => file);
  // Said here and not again where old copies are removed, so that each start says it once.
  removeFiles(path, logger, choose, () => {
    logger?.warn(
      'Old copies of the database are not removed, because "backups" beside it is not a real folder',
      { problemCode: NOT_REMOVED },
    );
  });
}

/** What the database says about one of its upgrades. */
export interface RecordedUpgrade {
  /** The version the upgrade reached. */
  readonly version: number;
  /** In milliseconds. Null for an upgrade from before times were recorded; damaged data can be anything. */
  readonly appliedAt: unknown;
}

interface Situation {
  readonly now: number;
  readonly upgradeTimes: ReadonlyMap<number, number>;
  /** The version the database had before its latest upgrade. */
  readonly latestUpgradeFrom: number | undefined;
  /** The copy this start relied on. */
  readonly justUsed: string | undefined;
}

/**
 * Removes the copies that are no longer needed. Only for a start that has succeeded: after a failed
 * one, any of them may be what the operator needs.
 *
 * The clock may be wrong now or may have been wrong when a copy was made, so a copy stays whenever
 * that is in doubt. A copy dated in the future is left alone and not counted, because either its
 * date or the clock is wrong and its age cannot be known. So is one that holds another version than
 * its name says: the app never makes one, so somebody has renamed it.
 */
export function removeOldBackups(
  path: string,
  {
    clock,
    logger,
    justUsed,
    isSame,
    readUpgrades,
  }: {
    readonly clock: Clock;
    readonly logger?: Logger | undefined;
    readonly justUsed: string | undefined;
    readonly isSame: CompareCopies;
    /** The upgrades the open database has recorded. */
    readonly readUpgrades: () => readonly RecordedUpgrade[];
  },
): void {
  const now = clock.now().getTime();
  const removed = removeFiles(path, logger, () => {
    const upgrades = readUpgrades();
    const upgradeTimes = timesOf(upgrades);
    const situation = {
      now,
      upgradeTimes,
      latestUpgradeFrom: latestUpgradeFrom(upgradeTimes),
      justUsed,
    };
    const datable = lookAtCopies(path, isSame.named, logger)
      .filter(({ takenAt }) => takenAt <= now)
      .filter(({ version, holds }) => holds === undefined || holds === version);
    const unneeded = (counted: readonly (typeof datable)[number][]): typeof datable => {
      // Twice, so that a damaged copy never takes the place of a whole one, and is not removed sooner
      // than a whole one either: part of it may still be of use.
      const needed = new Set([
        ...neededOf(counted, situation),
        ...neededOf(
          counted.filter(({ holds }) => holds !== undefined),
          situation,
        ),
      ]);
      return datable.filter((copy) => !needed.has(copy));
    };
    const old = unneeded(datable);
    const doubt = doubtAboutClock(upgrades, now);
    if (old.length > 0 && doubt !== undefined) {
      logger?.warn(doubt.message, { problemCode: NOT_REMOVED, kept: old.length, ...doubt.fields });
      return [];
    }
    // Only a copy that would go for want of a place can have been pushed out by repeated ones.
    // Otherwise they are not compared, because that can mean reading them to their end.
    const pushedOut = old.some(({ takenAt }) => isRecent(takenAt, now));
    return (pushedOut ? unneeded(withoutRepeats(datable, isSame)) : old).map(({ file }) => file);
  });
  if (removed > 0) logger?.info('Removed old copies of the database', { removed });
}

/** Leaves out each copy that a newer one repeats byte for byte. */
function withoutRepeats<T extends Copy>(newestFirst: readonly T[], isSame: CompareCopies): T[] {
  return newestFirst.filter(
    (copy, position) =>
      !newestFirst
        .slice(0, position)
        .some((newer) => newer.version === copy.version && isSame(newer, copy)),
  );
}

const isRecent = (takenAt: number, now: number): boolean => now - takenAt <= DAYS_TO_KEEP * DAY_MS;

function timesOf(upgrades: readonly RecordedUpgrade[]): Map<number, number> {
  return new Map(
    upgrades.flatMap(({ version, appliedAt }) =>
      isTime(appliedAt) ? [[version, appliedAt] as const] : [],
    ),
  );
}

/** One upgrade can take several steps, which all have the same time. */
function latestUpgradeFrom(times: ReadonlyMap<number, number>): number | undefined {
  const reached = Math.max(...times.keys());
  const steps = [...times].filter(([, time]) => time === times.get(reached));
  return steps.length === 0 ? undefined : Math.min(...steps.map(([version]) => version)) - 1;
}

/** False for damaged data, also for a number too large to be a date. */
function isTime(value: unknown): value is number {
  return typeof value === 'number' && !Number.isNaN(new Date(value).getTime());
}

/**
 * Why no copy may be removed now, and what the operator can do. Undefined when the clock is no
 * earlier than any recorded upgrade.
 */
function doubtAboutClock(
  upgrades: readonly RecordedUpgrade[],
  now: number,
): { message: string; fields: Record<string, string> } | undefined {
  const byHand =
    'You can delete the ones you do not need by hand, in the "backups" folder beside the database.';
  const recorded = upgrades.map(({ appliedAt }) => appliedAt).filter((time) => time !== null);
  const times = recorded.filter(isTime);
  if (times.length < recorded.length) {
    return {
      message:
        'Old copies of the database are not removed, because the recorded time of an upgrade is ' +
        `damaged. This lasts until that record is repaired. ${byHand}`,
      fields: {},
    };
  }
  const latest = Math.max(...times);
  if (latest <= now) return undefined;
  return {
    message:
      'Old copies of the database are not removed, because the clock is earlier than an upgrade ' +
      `this database has recorded. This lasts until the clock reaches the time in "until". ${byHand}`,
    fields: { until: new Date(latest).toISOString() },
  };
}

/**
 * The newest copies, and the one from just before the latest upgrade. That one is told by its
 * version as well as by its date, because an upgrade with the clock far behind gives it an old date.
 * The highest version is not always it: after a restore, copies of later versions can remain.
 */
function neededOf<T extends Copy>(copies: readonly T[], situation: Situation): T[] {
  const { now, upgradeTimes, latestUpgradeFrom: from, justUsed } = situation;
  const newest = Math.max(...copies.map(({ takenAt }) => takenAt));
  const highest = Math.max(...copies.map(({ version }) => version));
  return copies.filter((copy) => {
    // Copies with the same time all count as the newer one, because their order is unknown.
    const newer = copies.filter(({ takenAt }) => takenAt > copy.takenAt);
    return (
      copy.takenAt === newest ||
      copy.file === justUsed ||
      (newer.length < COPIES_TO_KEEP && isRecent(copy.takenAt, now)) ||
      ((copy.version === highest || copy.version === from) &&
        mayBeLastOfItsVersion(copy, copies, upgradeTimes.get(copy.version + 1)))
    );
  });
}

/**
 * Several copies of one version are left by upgrades that failed first. The copy of an upgrade has
 * the time recorded for that upgrade, or it was used again and is the newest up to that time. So a
 * copy dated after it shows that the dates cannot be trusted, and then it may be any.
 */
function mayBeLastOfItsVersion(
  copy: Copy,
  copies: readonly Copy[],
  upgradedAt: number | undefined,
): boolean {
  const newest = Math.max(
    ...copies.filter(({ version }) => version === copy.version).map(({ takenAt }) => takenAt),
  );
  return copy.takenAt === newest || (upgradedAt !== undefined && newest > upgradedAt);
}

interface Inside {
  /** The version of the database in the copy. Undefined when the copy does not count as a whole one. */
  readonly holds: number | undefined;
  /** Why the app does not count on it. */
  readonly problem?: Problem;
}

interface Problem {
  readonly problemCode: ProblemCode;
  /** That of the error, or one of the app's own. */
  readonly code: string;
}

const damaged = (code: string): Inside => ({
  holds: undefined,
  problem: { problemCode: NOT_RELIABLE, code },
});

type SeenCopy = Copy & Inside;

/**
 * The finished copies of this database with what is in them, newest first. One warning for each problem
 * code names all that are damaged or cannot be read, except those that this start has named before. The
 * app cannot always tell the two apart, so it must not call a copy useless: somebody might delete a good
 * one.
 */
function lookAtCopies(path: string, named: Set<string>, logger: Logger | undefined): SeenCopy[] {
  const copies = copiesOf(path).map((copy) => ({ ...copy, ...lookInside(copy.file) }));
  for (const problemCode of [REFUSED_BY_DISK, NOT_RELIABLE]) {
    const doubtful = copies.filter(
      ({ file, problem }) => problem?.problemCode === problemCode && !named.has(file),
    );
    if (doubtful.length === 0) continue;
    for (const { file } of doubtful) named.add(file);
    logger?.warn(
      'Some copies of the database from before an upgrade are damaged or could not be read at this ' +
        'start, so the app does not count on them. One that could not be read, for example because ' +
        'another program had locked it, may still be good: check it before you delete it. They are ' +
        'in the "backups" folder beside the database.',
      {
        problemCode,
        count: doubtful.length,
        copies: doubtful.map((copy) => ({ ...forLog(copy), code: copy.problem?.code })),
      },
    );
  }
  return copies;
}

/** What the log says about a copy. Not its path, which can hold a person's name. */
const forLog = ({ version, takenAt }: Copy): { version: number; takenAt: string } => ({
  version,
  takenAt: new Date(takenAt).toISOString(),
});

/** Reads only the first pages of a copy, so damage further on is not noticed. */
function lookInside(file: string): Inside {
  let client: Database.Database | undefined;
  try {
    // SQLite would leave files beside a copy that somebody has switched to a write-ahead log. It is
    // not looked into, but that alone does not mean that anything is wrong with it.
    if (usesWriteAheadLog(file)) return { holds: undefined };
    client = new Database(file, { readonly: true, fileMustExist: true, timeout: 0 });
    const pages = client.pragma('page_count', { simple: true });
    const pageSize = client.pragma('page_size', { simple: true });
    if (Number(pages) * Number(pageSize) !== statSync(file).size) {
      return damaged('WRONG_SIZE');
    }
    const tables = client
      .prepare<[], string>(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .pluck()
      .all();
    // The app copies only databases with tables. SQLite takes an empty file for one with none.
    if (tables.length === 0) return damaged('NO_TABLES');
    if (!tables.includes('__drizzle_migrations')) return { holds: 0 };
    return {
      holds: client.prepare<[], number>('SELECT count(*) FROM __drizzle_migrations').pluck().get(),
    };
  } catch (error) {
    const { code = 'unknown' } = describeError(error);
    return {
      holds: undefined,
      problem: { problemCode: diskProblem(error) ?? NOT_RELIABLE, code },
    };
  } finally {
    client?.close();
  }
}

function usesWriteAheadLog(file: string): boolean {
  const handle = openSync(file, 'r');
  try {
    // The file format's "write version" and "read version": 2 stands for a write-ahead log.
    const versions = Buffer.alloc(2);
    readSync(handle, versions, 0, 2, 18);
    return versions.includes(2);
  } finally {
    closeSync(handle);
  }
}

/**
 * Removes the files `choose` names from the database's own folder and returns how many went. When
 * `backups` is a link, nothing in the folder it leads to is touched and `onLink` is called.
 */
function removeFiles(
  path: string,
  logger: Logger | undefined,
  choose: () => readonly string[],
  onLink?: () => void,
): number {
  try {
    const folder = lstatSync(backupFolder(path), { throwIfNoEntry: false });
    if (folder === undefined) return 0;
    if (!folder.isDirectory()) {
      onLink?.();
      return 0;
    }
    return unlinkEach(choose(), logger);
  } catch (error) {
    // The copies were not even looked at, so they may not be what is at fault.
    logFailure(error, problemCodeOf(error), logger);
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
      logFailure(error, NOT_REMOVED, logger);
    }
  }
  return removed;
}

/** Logged and never thrown, because a copy too many is no reason to keep the app from starting. */
function logFailure(error: unknown, otherwise: ProblemCode, logger: Logger | undefined): void {
  logger?.warn('Could not remove an old or unfinished copy of the database', {
    problemCode: diskProblem(error) ?? otherwise,
    ...describeError(error),
  });
}

export interface CompareCopies {
  /** Whether two copies are the same byte for byte. */
  (one: Copy, other: Copy): boolean;
  /** The copies that a warning of this start has named, so that no other one names them again. */
  readonly named: Set<string>;
}

/**
 * For one start. False when either copy cannot be read, so that a copy is made or kept rather than
 * relied on or removed. A copy that could not be read is named in the log once and not tried again.
 */
export function copyComparer(logger: Logger | undefined): CompareCopies {
  const unreadable = new Set<string>();
  const named = new Set<string>();
  const isSame = (one: Copy, other: Copy): boolean => {
    if (unreadable.has(one.file) || unreadable.has(other.file)) return false;
    const handles: number[] = [];
    let reading = one;
    try {
      const { size } = statSync(one.file);
      reading = other;
      if (statSync(other.file).size !== size) return false;
      reading = one;
      const a = openSync(one.file, 'r');
      handles.push(a);
      reading = other;
      const b = openSync(other.file, 'r');
      handles.push(b);
      const left = Buffer.alloc(1024 * 1024);
      const right = Buffer.alloc(left.length);
      for (;;) {
        reading = one;
        const length = readSync(a, left);
        reading = other;
        if (readSync(b, right) !== length) return false;
        if (length === 0) return true;
        if (!left.subarray(0, length).equals(right.subarray(0, length))) return false;
      }
    } catch (error) {
      unreadable.add(reading.file);
      if (!named.has(reading.file)) {
        named.add(reading.file);
        logger?.warn('Could not read a copy of the database to compare it with another', {
          problemCode: diskProblem(error) ?? NOT_RELIABLE,
          ...describeError(error),
          ...forLog(reading),
        });
      }
      return false;
    } finally {
      for (const handle of handles) closeSync(handle);
    }
  };
  return Object.assign(isSame, { named });
}

/**
 * What the system says when a disk is full, read-only or damaged, or refuses the app. SQLite has names
 * of its own for a full disk and for a fault.
 */
const OF_THE_DISK = /^(?:EACCES|EPERM|EROFS|ENOSPC|EIO|SQLITE_FULL|SQLITE_IOERR(?:_[A-Z_]+)?)$/;

/** The code for a problem with the disk and not with what is on it. Only for an error from using a file. */
export function diskProblem(error: unknown): ProblemCode | undefined {
  const { code = '' } = describeError(error);
  return OF_THE_DISK.test(code) || isQuotaUsedUp(error) ? REFUSED_BY_DISK : undefined;
}

/** Node has no name for a full quota (EDQUOT), so it is told by its number. */
const isQuotaUsedUp = (error: unknown): boolean =>
  error instanceof Error && 'errno' in error && error.errno === -constants.errno.EDQUOT;

/** The database holds personal data, so nobody but the app's own user may read it or its copies. */
export function createOwnerOnly(file: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  closeSync(openSync(file, 'a', 0o600));
}

/**
 * Makes sure a power cut after the first start cannot take away the folder of the database, whose
 * name is in the folder above it. SQLite flushes only the folder of the database itself. Call it
 * with the real path, before the database is used.
 *
 * It flushes the folders above up to the mount point, because any of them may be new. An empty
 * database is the sign that this is still needed, and not that this start made a folder: an earlier
 * start may have made it and been cut off. Once something is saved, the names were flushed before it.
 */
export function flushNewDataFolder(path: string): void {
  if (statSync(path).size > 0) return;
  let folder = dirname(path);
  while (isInSameFileSystemAsFolderAbove(folder)) {
    folder = dirname(folder);
    flushFolder(folder);
  }
}

/**
 * False for the root and for a mount point. A mount point was there before the app started, because a
 * new folder is always in the file system of the one above it. The folders above it may be on another
 * disk, whose faults must not stop the start. Also false when the folder above cannot be looked at.
 */
function isInSameFileSystemAsFolderAbove(folder: string): boolean {
  const above = dirname(folder);
  if (above === folder) return false;
  try {
    return statSync(above).dev === statSync(folder).dev;
  } catch {
    return false;
  }
}

/**
 * Waits until the names in a folder would survive a power cut. Not every system can do this: some
 * network drives and Windows refuse it, and it needs the right to read the folder. The names are
 * then as safe as they can be, and that is no reason to keep the app from starting.
 */
function flushFolder(folder: string): void {
  try {
    flushToDisk(folder, 'r');
  } catch (error) {
    if (savingFailed(error)) throw error;
  }
}

/** Whether the system tried to save something and could not, as opposed to cannot try. */
function savingFailed(error: unknown): boolean {
  const { code } = describeError(error);
  return code === 'EIO' || code === 'ENOSPC' || isQuotaUsedUp(error);
}

function flushToDisk(path: string, flags: 'r' | 'r+'): void {
  const handle = openSync(path, flags);
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}
