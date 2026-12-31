import type { UpstreamRecord } from '@unlisted/core';
import { readUpstreamRecord } from '../state/index.js';
import type { OpenedFolder } from './job.js';
import { readCountingRecord } from './record-copy.js';

const NOTHING_SAVED: UpstreamRecord = {
  fingerprint: undefined,
  requests: [],
  waiting: [],
  mailRead: [],
};

/**
 * The record that counts. It starts no process, so people can see their requests while a job runs or
 * upstream is missing. `before` is as in `readCountingRecord`.
 */
export const readRecord = (folder: OpenedFolder, before?: string): Promise<UpstreamRecord> =>
  readIn(folder, async (home) => (await readCountingRecord(home, before)).record);

/** The record in the person's folder itself, which is the only one that upstream would go by. */
export const readOwnRecord = (folder: OpenedFolder): Promise<UpstreamRecord> =>
  readIn(folder, readUpstreamRecord);

async function readIn(
  folder: OpenedFolder,
  read: (home: string) => Promise<UpstreamRecord | undefined>,
): Promise<UpstreamRecord> {
  let record: UpstreamRecord | undefined;
  try {
    record = await read(folder.home);
  } catch (error) {
    await folder.checkAgain();
    throw error;
  }
  if (record !== undefined) return record;
  // No record, or no folder any more? A disk can go away between the first check and the read.
  await folder.checkAgain();
  return NOTHING_SAVED;
}
