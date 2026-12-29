import type { UpstreamRecord } from '@unlisted/core';
import { readUpstreamRecord } from '../state/index.js';
import type { PersonJob } from './job.js';

const NOTHING_SAVED: UpstreamRecord = {
  fingerprint: undefined,
  requests: [],
  waiting: [],
  mailRead: [],
};

/** Starts no process, so people can see their requests while a job runs or upstream is missing. */
export async function readRecord(job: PersonJob): Promise<UpstreamRecord> {
  let record: UpstreamRecord | undefined;
  try {
    record = await readUpstreamRecord(job.home);
  } catch (error) {
    await job.checkFolderAgain();
    throw error;
  }
  if (record !== undefined) return record;
  // No record, or no folder any more? A disk can go away between the first check and the read.
  await job.checkFolderAgain();
  return NOTHING_SAVED;
}
