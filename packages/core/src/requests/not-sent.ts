import type { PersonId } from '../ids.js';
import type { Job, JobKind } from '../jobs/job.js';
import type { JobRepository } from '../ports/job-repository.js';
import type { StoredRequests } from '../ports/request-repository.js';
import type { LetterId, PerhapsNotSent, UpstreamRecord } from '../ports/upstream.js';
import type { ReadRequests } from './from-record.js';
import type { KnownRequest, LetterNotSent } from './request.js';

/**
 * The same read, with the letters that upstream counts as sent although nothing sent them. Those that are
 * stored stay as long as they are true. A new one is added only when `reading` is the one job that lies between
 * what is stored and this read: reading the mailbox sends nothing and marks nothing, so a letter that has the
 * line of one that went was only taken for it.
 */
export function withNotSent(
  stored: StoredRequests,
  read: ReadRequests,
  reading: Pick<Job, 'startedAt'> | undefined,
  /** Nobody knows whether these went, so nothing is said of them. */
  inDoubt: readonly LetterId[],
): ReadRequests {
  const known = new Map(stored.requests.map((request) => [request.ref, request]));
  const waiting = new Map(read.waiting.filter(isFirst).map((letter) => [letter.ref, letter]));
  const waited = new Map(stored.waiting.filter(isFirst).map((letter) => [letter.ref, letter]));
  const doubted = new Set(inDoubt.filter(isFirst).map(({ ref }) => ref));
  const notSentOf = (request: KnownRequest): LetterNotSent | undefined => {
    const before = known.get(request.ref);
    if (before === undefined || waiting.has(request.ref)) return undefined;
    const taken = reading && newlyTaken(before, read.perhapsNotSent.get(request.ref));
    if (taken !== undefined && !doubted.has(request.ref)) {
      const at = reading?.startedAt;
      if (at !== undefined && isOnDayOf(at, taken.day)) {
        const letter = waited.get(request.ref) ?? taken.letter;
        return {
          ...{ line: taken.line, at },
          ...(letter && { letter: { to: letter.to, subject: letter.subject, text: letter.text } }),
        };
      }
    }
    const kept = before.notSent;
    if (kept === undefined) return undefined;
    const last = read.went.get(request.ref)?.wentLines.findLast(isOfLetter)?.line;
    return last === kept.line && request.log[last] === before.log[last] ? kept : undefined;
  };
  return {
    ...read,
    requests: read.requests.map((request) => {
      const notSent = notSentOf(request);
      return notSent === undefined ? request : { ...request, notSent };
    }),
  };
}

const isFirst = ({ followUp }: LetterId): boolean => followUp === undefined;
const isOfLetter = ({ what }: { readonly what: string }): boolean => what === 'first-letter';

const newlyTaken = (
  before: KnownRequest,
  taken: PerhapsNotSent | undefined,
): PerhapsNotSent | undefined =>
  before.sentAt !== undefined && taken !== undefined && taken.line >= before.log.length
    ? taken
    : undefined;

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/**
 * Upstream writes the day by the clock of the server, which can be the one before or after. When the job is from
 * another time, an older database was put back, and nobody knows what was done since.
 */
const isOnDayOf = (startedAt: Date, day: string | undefined): boolean => {
  const from = Date.parse(`${day ?? ''}T00:00:00.000Z`);
  const time = startedAt.getTime();
  return time > from - DAY_IN_MS && time < from + 2 * DAY_IN_MS;
};

/** Whether `withNotSent` has to know which job it was. Nearly always nothing of this kind is new. */
export const isAnyTaken = (stored: StoredRequests, { perhapsNotSent }: ReadRequests): boolean =>
  stored.requests.some(
    (request) => newlyTaken(request, perhapsNotSent.get(request.ref)) !== undefined,
  );

/** Enough to see all that can have begun since the last read. If not, nothing is said. */
const MOST_JOBS = 100;

/** These send nothing and tell upstream of no letter that it went. */
const SAYS_OF_NONE_THAT_IT_WENT: ReadonlySet<JobKind> = new Set<JobKind>([
  'read_replies',
  'prepare',
  'chase',
  'update_profile',
  'test_mailbox',
]);

/**
 * The look for replies that made the difference between what is stored and this record. Undefined when
 * something else may have noted that a letter went, or when nobody can tell.
 */
export async function readingSince(
  jobs: Pick<JobRepository, 'find' | 'listNewest'>,
  personId: PersonId,
  { mark, readAt, readFrom }: StoredRequests,
  { fingerprint }: Pick<UpstreamRecord, 'fingerprint'>,
): Promise<Job | undefined> {
  if (readAt === undefined || readFrom === undefined) return undefined;
  if (mark.kind === 'job') {
    // This job began with the record that was read last.
    const job = mark.before === readFrom ? await jobs.find(personId, mark.jobId) : undefined;
    return job?.kind === 'read_replies' ? job : undefined;
  }
  if (mark.kind !== 'left' || mark.fingerprint !== fingerprint) return undefined;
  // The app ended before it had read what its last job left. So all jobs count that may have done something
  // since the last read, also the one in which that was.
  const newest = await jobs.listNewest(personId, MOST_JOBS);
  const isSince = ({ finishedAt, startedAt }: Job): boolean =>
    startedAt !== undefined && !(finishedAt !== undefined && finishedAt <= readAt);
  const since = newest.filter(isSince);
  const isAll = newest.length < MOST_JOBS || newest.length > since.length;
  return isAll && since.every(({ kind }) => SAYS_OF_NONE_THAT_IT_WENT.has(kind))
    ? since.find(({ kind }) => kind === 'read_replies')
    : undefined;
}
