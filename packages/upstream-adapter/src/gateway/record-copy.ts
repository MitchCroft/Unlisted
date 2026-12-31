import { lstat, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  PersonFolderError,
  RecordReplacedError,
  UpstreamError,
  type Logger,
  type PersonId,
  type UpstreamRecord,
} from '@unlisted/core';
import {
  DamagedStateError,
  fingerprintOf,
  readRecordAt,
  readUpstreamRecord,
} from '../state/index.js';
import {
  codeOf,
  readRecordFile,
  readStateFile,
  REPLACED_FILE,
  STATE_FILE,
} from '../state/state-file.js';
import { MailStop } from './failures.js';
import type { OpenedFolder } from './job.js';

// Upstream writes the record of a person, and the app never does. This is the one exception
// (docs/architecture/decisions/0016-record-put-back.md). What a mail says ends up in the record, so mail
// can make one that nobody can use. Then the person gets the one from before the check back.
//
// It is safe only as long as the record from before does not hide that a letter went. The app itself sends
// none while there is a copy: it is made right before the mailbox check, and whatever calls upstream after
// that check has to deal with it first. When something else has used the folder meanwhile, the copy counts
// for nothing (`whyNotUsed`).

/** Beside the person's folder, where no job can reach it. It is on the same disk, for the rename. */
const copyOf = (home: string): string => `${home}.before-check`;
/** Counts for nothing. It is not whole when the app was killed while it wrote it. */
const unfinishedCopyOf = (home: string): string => `${copyOf(home)}.new`;

/** Keeps the record as it is now, byte for byte. `record` is what upstream left there last. */
export async function copyRecord(home: string, record: UpstreamRecord): Promise<void> {
  const bytes = await readStateFile(home);
  if (bytes === undefined || fingerprintOf(bytes) !== record.fingerprint) {
    throw new RecordReplacedError();
  }
  try {
    const file = await open(unfinishedCopyOf(home), 'wx', 0o600);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(unfinishedCopyOf(home), copyOf(home));
    await flushFolder(dirname(home));
  } catch (error) {
    // If this fails too, the next job tries it again. The mailbox was not opened, so nothing is lost.
    await dropCopy(home).catch(() => undefined);
    throw new MailStop({
      stopped: 'disk-full',
      reason:
        "the app cannot save a copy of the person's record, and does not open the mailbox without one",
      code: codeOf(error) ?? 'unknown',
    });
  }
}

/** For a copy that was not needed, because upstream did not open the mailbox. */
export async function dropCopy(home: string): Promise<void> {
  await rm(unfinishedCopyOf(home), { force: true });
  await rm(copyOf(home), { force: true });
  await flushFolder(dirname(home));
}

/** The record that counts. */
export interface CountingRecord {
  /** Undefined when upstream has saved nothing for the person yet. */
  readonly record: UpstreamRecord | undefined;
  /** Why the one in the person's folder cannot be used. Then this is the copy from before the check. */
  readonly insteadOf?: DamagedStateError;
}

/**
 * Reads the record in the person's folder. When a mailbox check left one that cannot be used, the copy
 * from before it counts, also before the app has put it back. Any record that can be used counts as it
 * is, also an older one: `RecordCheck` in packages/core has to see it.
 *
 * `before` is the fingerprint of the record right before the check. Who made no copy does not know it, for
 * example after a restart of the app, and goes by what the files themselves say.
 */
export async function readCountingRecord(home: string, before?: string): Promise<CountingRecord> {
  // The second try is for a copy that was put back in between.
  for (let attempt = 1; ; attempt += 1) {
    const inFolder = await unlessDamaged(readUpstreamRecord(home));
    if (inFolder instanceof DamagedStateError || inFolder === undefined) {
      const copy = await unlessDamaged(readRecordAt(copyOf(home)));
      // There is a copy only of somebody who had a record.
      const insteadOf = inFolder ?? new DamagedStateError('it is gone');
      if (copy instanceof DamagedStateError) throw insteadOf;
      if (copy !== undefined) {
        const reason = await whyNotUsed(home, copy, before);
        if (reason === undefined) return { record: copy, insteadOf };
        throw new DamagedStateError(
          `${insteadOf.why}. The copy from before a mailbox check is not used, because ${reason}`,
        );
      }
      if (attempt === 1) continue;
      if (inFolder !== undefined) throw inFolder;
    }
    return { record: inFolder };
  }
}

/**
 * Why a copy that can be read counts for nothing. Undefined when it does count.
 *
 * With each save, upstream first writes the record that it replaces to `state.bak`, and a mailbox check
 * saves once. So after a check, that is the record from right before it. Whatever else saved since the copy
 * was made may have sent a letter that the copy does not know of, and then it is another one.
 */
async function whyNotUsed(
  home: string,
  { fingerprint }: UpstreamRecord,
  before: string | undefined,
): Promise<string | undefined> {
  if (before !== undefined && fingerprint !== before) return 'another check has made it';
  const replaced = await unlessDamaged(readRecordFile(join(home, REPLACED_FILE)));
  return Buffer.isBuffer(replaced) && fingerprintOf(replaced) === fingerprint
    ? undefined
    : 'something else has saved the record since it was made';
}

/** What became of the copy. Empty when there was none, or the record in the folder can be used. */
export interface Settled {
  /** Why it cannot be used. The person has the one from before the check again. */
  readonly insteadOf?: DamagedStateError;
  /** The copy may still be there, so upstream must not be called. */
  readonly failed?: PersonFolderError | UpstreamError;
}

/**
 * Deals with the copy, if there is one: puts it back in place of a record that cannot be used, and else
 * removes it. Only for when no process of upstream runs for the person. What it did is in the log, and it
 * never throws. When the check cannot have saved anything, the copy is only removed.
 *
 * It can be cut off anywhere, and done again. The copy stays until the record in the folder can be used
 * and is safe on the disk. When neither of the two can be used, both stay as they are.
 *
 * `known` is for the job that made the copy. Without it, nobody knows how its check ended.
 */
export async function settleCopy(
  folder: OpenedFolder,
  logger: Logger,
  known?: { readonly maySave: boolean; readonly before: string | undefined },
): Promise<Settled> {
  const { home, personId } = folder;
  let insteadOf: DamagedStateError | undefined;
  try {
    await rm(unfinishedCopyOf(home), { force: true });
    if (!(await isThere(copyOf(home)))) return {};
    if (known?.maySave === false) {
      await dropCopy(home);
      return {};
    }
    try {
      ({ insteadOf } = await readCountingRecord(home, known?.before));
    } catch (error) {
      // It is no loss of the record when the whole folder is gone, for example because a disk is.
      await folder.checkAgain();
      throw error;
    }
    if (insteadOf === undefined) {
      // Upstream does not wait for the disk when it saves.
      await flush(join(home, STATE_FILE));
      await flushFolder(home);
      await dropCopy(home);
      return {};
    }
    await folder.checkAgain();
    await rename(copyOf(home), join(home, STATE_FILE));
  } catch (error) {
    // These are about the folder or the record, and whoever looks at them next says so.
    if (error instanceof PersonFolderError || error instanceof DamagedStateError) {
      return { failed: error };
    }
    const fields = aboutDisk(error, personId);
    logger.error(NOT_SETTLED, fields);
    const failed = new UpstreamError(
      'disk',
      `${NOT_SETTLED}: ${fields.reason}`,
      fields.problemCode,
    );
    return { ...(insteadOf === undefined ? {} : { insteadOf }), failed };
  }
  logger.warn(
    'A mailbox check left a record of a person that cannot be used. The one from before the check is ' +
      'back, and the next check reads the same mail again',
    { personId, problemCode: 'RECORD-01', reason: insteadOf.message },
  );
  try {
    await flushFolder(home);
    await flushFolder(dirname(home));
  } catch (error) {
    // The record is back all the same. A power cut can undo it, and then the next job finds the copy again.
    logger.error(NOT_CONFIRMED, aboutDisk(error, personId));
  }
  return { insteadOf };
}

/** For the log. The system's own text for an error repeats the path. */
function aboutDisk(error: unknown, personId: PersonId) {
  const code = codeOf(error);
  return {
    personId,
    problemCode: 'DISK-01',
    reason: error instanceof UpstreamError ? error.message : `the system says ${code ?? 'unknown'}`,
    ...(code === undefined ? {} : { code }),
  } as const;
}

const NOT_SETTLED =
  "The app cannot put back or remove the copy of a person's record from before a mailbox check. No job " +
  'starts for them before it can';
const NOT_CONFIRMED =
  "A person's record from before a mailbox check is back, but the disk does not confirm that it is saved";

async function unlessDamaged<T>(reading: Promise<T>): Promise<T | DamagedStateError> {
  try {
    return await reading;
  } catch (error) {
    if (error instanceof DamagedStateError) return error;
    throw error;
  }
}

async function isThere(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return false;
    throw error;
  }
}

/** Waits until this would survive a power cut. */
async function flush(path: string): Promise<void> {
  const handle = await open(path);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Some network drives cannot do this for a folder. They are then as safe as they can be. */
async function flushFolder(path: string): Promise<void> {
  try {
    await flush(path);
  } catch (error) {
    if (codeOf(error) !== 'EINVAL') throw error;
  }
}
