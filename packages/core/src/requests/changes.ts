import type { RequestRef } from '../ids.js';
import type { RequestChanges, StoredMark, StoredRequests } from '../ports/request-repository.js';
import type { UpstreamRecord } from '../ports/upstream.js';
import type { ReadRequests } from './from-record.js';
import type { KeptLetter, KnownRequest } from './request.js';

/**
 * Why a record that could be read is not the newest one, if it is not. The checks rest on what upstream
 * never does (docs/research/upstream-findings.md, section 3): it takes no request off its list that a
 * letter went for, never changes when that was, and only adds lines to the end of its history.
 */
export function whyNotNewest(
  stored: StoredRequests,
  { fingerprint }: UpstreamRecord,
  { requests }: ReadRequests,
): 'lost' | 'older' | undefined {
  const known = [...stored.requests, ...stored.damaged.requests];
  if (fingerprint === undefined) {
    return hadRecord(stored.mark) || known.length > 0 ? 'lost' : undefined;
  }
  const now = new Map(requests.map((request) => [request.ref, request]));
  const isOlder = (ref: RequestRef | undefined, { sentAt, log }: Compared): boolean =>
    sentAt !== undefined && !(ref !== undefined && goesOn(now.get(ref), sentAt, log));
  if (stored.requests.some((request) => isOlder(request.ref, request))) return 'older';
  const { requests: damaged } = stored.damaged;
  if (damaged.some(({ ref, saved }) => saved !== undefined && isOlder(ref, saved))) return 'older';
  // Of the other damaged rows, only the reference is compared. If that is the damaged part, the record
  // has the request under a reference that the app does not know. An older copy has nothing new that went.
  const missing = damaged.filter(({ ref, went }) => went && (ref === undefined || !now.has(ref)));
  const refs = new Set(known.map(({ ref }) => ref));
  const unknown = requests.filter(({ ref, sentAt }) => sentAt !== undefined && !refs.has(ref));
  return missing.length > unknown.length ? 'older' : undefined;
}

const hadRecord = (mark: StoredMark): boolean =>
  mark.kind === 'left' || (mark.kind === 'job' && mark.before !== undefined);

type Compared = Pick<KnownRequest, 'sentAt' | 'log'>;

const goesOn = (request: KnownRequest | undefined, sentAt: Date, log: readonly string[]): boolean =>
  request?.sentAt?.getTime() === sentAt.getTime() &&
  log.every((line, index) => request.log[index] === line);

/** What has to be written so that the stored rows match the read. Rows that are damaged are replaced. */
export function changesFrom(
  stored: StoredRequests,
  read: ReadRequests,
): Pick<RequestChanges, 'changed' | 'removed' | 'waiting' | 'sent'> {
  const { damaged } = stored;
  const isWaitingSame =
    damaged.waiting.length === 0 && textOf(stored.waiting) === textOf(read.waiting);
  return {
    ...(damaged.requests.length > 0
      ? { changed: read.requests, removed: 'all' }
      : requestChanges(stored.requests, read.requests)),
    waiting: isWaitingSame ? undefined : read.waiting,
    sent: notKept(stored.sent, read.sent),
  };
}

function requestChanges(
  stored: readonly KnownRequest[],
  read: readonly KnownRequest[],
): { readonly changed: readonly KnownRequest[]; readonly removed: readonly RequestRef[] } {
  const before = new Map(stored.map((request) => [request.ref, textOf(request)]));
  const refs = new Set(read.map(({ ref }) => ref));
  return {
    changed: read.filter((request) => before.get(request.ref) !== textOf(request)),
    removed: stored.map(({ ref }) => ref).filter((ref) => !refs.has(ref)),
  };
}

/**
 * The letters that are not there yet. One without a subject is one whose subject upstream has replaced
 * since. The text tells whether it is there.
 */
function notKept(stored: readonly KeptLetter[], read: readonly KeptLetter[]): KeptLetter[] {
  const kept = new Map<RequestRef, KeptLetter[]>();
  for (const letter of stored) {
    // Upstream's record holds none of the follow-ups that went.
    if (letter.followUp !== undefined) continue;
    kept.set(letter.ref, [...(kept.get(letter.ref) ?? []), letter]);
  }
  return read.filter(
    ({ ref, subject, text }) =>
      !kept
        .get(ref)
        ?.some(
          (letter) => letter.text === text && (subject === undefined || letter.subject === subject),
        ),
  );
}

/** The same text for the same values, in whatever order the fields are. */
const textOf = (value: unknown): string =>
  JSON.stringify(value, (_key, part: unknown) =>
    typeof part === 'object' && part !== null && !Array.isArray(part)
      ? Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))
      : part,
  );
