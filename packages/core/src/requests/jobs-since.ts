import type { PersonId } from '../ids.js';
import type { Job } from '../jobs/job.js';
import type { JobRepository } from '../ports/job-repository.js';
import type { StoredRequests } from '../ports/request-repository.js';
import type { UpstreamRecord } from '../ports/upstream.js';

/** Enough to see all that can have begun since the last read. If not, nobody can tell. */
const MOST_JOBS = 100;

/**
 * All jobs that can have made the difference between what is stored and this record, the newest first. Undefined
 * when nobody can tell which ones these are.
 */
export async function jobsSince(
  jobs: Pick<JobRepository, 'find' | 'listNewest'>,
  personId: PersonId,
  { mark, readAt, readFrom }: StoredRequests,
  { fingerprint }: Pick<UpstreamRecord, 'fingerprint'>,
): Promise<readonly Job[] | undefined> {
  if (readAt === undefined || readFrom === undefined) return undefined;
  if (mark.kind === 'job') {
    // This job began with the record that was read last.
    const job = mark.before === readFrom ? await jobs.find(personId, mark.jobId) : undefined;
    return job && [job];
  }
  if (mark.kind !== 'left' || mark.fingerprint !== fingerprint) return undefined;
  // The app ended before it had read what its last job left. So all jobs count that may have done something
  // since the last read, also the one in which that was.
  const newest = await jobs.listNewest(personId, MOST_JOBS);
  const since = newest.filter(
    ({ finishedAt, startedAt }) =>
      startedAt !== undefined && !(finishedAt !== undefined && finishedAt <= readAt),
  );
  const isAll = newest.length < MOST_JOBS || newest.length > since.length;
  return isAll ? since : undefined;
}
