import { asAuditEntryId, type DetailsOf } from '../audit/audit-entry.js';
import { describeError } from '../errors/describe-error.js';
import type { AuditRepository } from '../ports/audit-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type { Timers } from '../ports/timers.js';
import { problemCodeOf } from '../problems/problems.js';

/** Why a sign-in failed, and at which account if that is known. */
export type FailedSignIn =
  | Pick<DetailsOf<'login-refused'>, 'why'>
  | Pick<DetailsOf<'login-refused-to-account'>, 'why' | 'account'>;

interface Stretch {
  readonly failure: FailedSignIn;
  readonly since: number;
  readonly stopWaiting: () => void;
  count: number;
}

/** How long failures are counted before they become one entry. */
const STRETCH_MS = 60 * 60_000;
/** A timer comes a little late, and that is not one more minute. */
const LATE_MS = 1_000;
/** More does not fit into an audit entry. */
const MOST = 100_000;

export interface FailedSignInsParts {
  readonly audit: AuditRepository;
  readonly ids: IdGenerator;
  readonly timers: Timers;
  readonly logger: Logger;
}

/**
 * Writes failed sign-ins into the audit trail: one entry with a count for each account and reason in an
 * hour, however often somebody tries. Entries are kept for good, so one for each try would let a stranger
 * fill the database.
 *
 * It is never told what was typed. It knows an account only by its id.
 */
export class FailedSignIns {
  private readonly stretches = new Map<string, Stretch>();
  private readonly writing = new Set<Promise<void>>();

  constructor(private readonly parts: FailedSignInsParts) {}

  /** Only counts, so that no answer takes longer because of what it says. */
  add(failure: FailedSignIn): void {
    const { why } = failure;
    const key = 'account' in failure ? `${why} ${failure.account}` : why;
    const known = this.stretches.get(key);
    if (known !== undefined) {
      known.count += 1;
      return;
    }
    const { timers, logger } = this.parts;
    this.stretches.set(key, {
      failure,
      since: timers.now(),
      stopWaiting: timers.after(STRETCH_MS, () => {
        this.end(key);
      }),
      count: 1,
    });
    if (why === 'too-many-tries') {
      logger.warn(
        'Too many failed sign-ins, so the next try has to wait. This is logged once an hour at most',
      );
    }
  }

  /** Writes down what was counted so far. For the end of the app, before the database is closed. */
  async stop(): Promise<void> {
    for (const key of this.stretches.keys()) this.end(key);
    await Promise.all(this.writing);
  }

  private end(key: string): void {
    const stretch = this.stretches.get(key);
    if (stretch === undefined) return;
    this.stretches.delete(key);
    stretch.stopWaiting();
    const written = this.write(stretch).finally(() => this.writing.delete(written));
    this.writing.add(written);
  }

  /** Never fails, because nobody waits for it but `stop`. */
  private async write(stretch: Stretch): Promise<void> {
    const { audit, ids, logger, timers } = this.parts;
    const { failure, since, count } = stretch;
    // So many minutes before the time of the entry was the first try (`triedAt`).
    const minutes = Math.max(0, Math.ceil((timers.now() - since - LATE_MS) / 60_000));
    const stretchOf = { times: Math.min(count, MOST), minutes: Math.min(minutes, MOST) };
    const entry = {
      id: asAuditEntryId(ids.newId()),
      personId: undefined,
      // Nobody knows who that was. Certainly it was nobody who has shown that the account is theirs.
      accountId: undefined,
    };
    try {
      await audit.add(
        'account' in failure
          ? {
              ...entry,
              action: 'login-refused-to-account',
              details: { why: failure.why, account: failure.account, ...stretchOf },
            }
          : { ...entry, action: 'login-refused', details: { why: failure.why, ...stretchOf } },
      );
    } catch (error) {
      logger.error('Failed sign-ins could not be written into the audit trail', {
        problemCode: problemCodeOf(error),
        why: failure.why,
        times: count,
        ...describeError(error),
      });
    }
  }
}
