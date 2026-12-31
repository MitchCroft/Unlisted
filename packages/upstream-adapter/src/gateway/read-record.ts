import type { UpstreamRecord } from '@unlisted/core';
import type { OpenedFolder } from './job.js';
import { readCountingRecord } from './record-copy.js';

const NOTHING_SAVED: UpstreamRecord = {
  fingerprint: undefined,
  requests: [],
  waiting: [],
  mailRead: [],
};

/** Starts no process, so people can see their requests while a job runs or upstream is missing. */
export async function readRecord(folder: OpenedFolder): Promise<UpstreamRecord> {
  let record: UpstreamRecord | undefined;
  try {
    ({ record } = await readCountingRecord(folder.home));
  } catch (error) {
    await folder.checkAgain();
    throw error;
  }
  if (record !== undefined) return record;
  // No record, or no folder any more? A disk can go away between the first check and the read.
  await folder.checkAgain();
  return NOTHING_SAVED;
}
