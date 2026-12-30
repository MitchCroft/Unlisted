import type { PersonId } from '../ids.js';
import type { RecordMark, StoredMark } from '../ports/request-repository.js';
import type { RecordSeen, UpstreamRuns } from '../ports/upstream-runs.js';

/** What upstream left in the person's folder when it was called last. */
export type LeftRecord =
  | Extract<RecordMark, { readonly kind: 'none' | 'left' }>
  /** There is no record any more, although there was one. */
  | { readonly kind: 'lost' }
  | { readonly kind: 'unreadable'; readonly error: unknown };

/** A call of upstream was refused before it was made. The log shows the class and the message. */
export abstract class UpstreamNotCalledError extends Error {}

export class RecordReplacedError extends UpstreamNotCalledError {
  constructor() {
    super(
      "Upstream was not called: the record in the person's folder is another one than the app expects " +
        'there',
    );
  }
}

/** A mistake in the app. Nothing is known about the record. */
export class OutsideGuardedJobError extends UpstreamNotCalledError {
  constructor() {
    super(
      'Upstream was not called: the person has no job that RecordCheck guards, or the gateway has other ' +
        'RunRecords than RecordCheck',
    );
  }
}

/**
 * What upstream left in the folder of each person who has a job now. `RecordCheck` says which record a job
 * begins with, and the gateway tells the rest. One for all jobs of the process, and both of them use it.
 *
 * This is known the moment upstream has ended. Nobody has to look at the folder later, when somebody may
 * have put another copy there, for example while the database is away.
 */
export class RunRecords implements UpstreamRuns {
  private readonly left = new Map<PersonId, LeftRecord>();

  /** A job may call upstream for the person from now on. */
  begin(personId: PersonId, fingerprint: string | undefined): void {
    this.left.set(personId, markOf(fingerprint));
  }

  /** The job calls upstream no more. Undefined when none has begun. */
  end(personId: PersonId): LeftRecord | undefined {
    const left = this.left.get(personId);
    this.left.delete(personId);
    return left;
  }

  /** Throws an `UpstreamNotCalledError` for any other record, and outside a job that `RecordCheck` guards. */
  starts(personId: PersonId, fingerprint: string | undefined): void {
    const left = this.left.get(personId);
    if (left === undefined) throw new OutsideGuardedJobError();
    if (!isAsLeft(left, fingerprint)) throw new RecordReplacedError();
  }

  ended(personId: PersonId, seen: RecordSeen): void {
    const before = this.left.get(personId);
    // `starts` has let it through, so there is one, unless the job did not wait for upstream.
    if (before === undefined) return;
    this.left.set(personId, leftOf(before, seen));
  }
}

export const markOf = (
  fingerprint: string | undefined,
): Extract<LeftRecord, { readonly kind: 'none' | 'left' }> =>
  fingerprint === undefined ? { kind: 'none' } : { kind: 'left', fingerprint };

export const isAsLeft = (
  left: LeftRecord | StoredMark,
  fingerprint: string | undefined,
): boolean =>
  left.kind === 'none'
    ? fingerprint === undefined
    : left.kind === 'left' && left.fingerprint === fingerprint;

function leftOf(before: LeftRecord, seen: RecordSeen): LeftRecord {
  if ('error' in seen) return { kind: 'unreadable', error: seen.error };
  if (seen.fingerprint === undefined && before.kind !== 'none') return { kind: 'lost' };
  return markOf(seen.fingerprint);
}
