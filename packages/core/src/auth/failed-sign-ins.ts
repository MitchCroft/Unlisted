import { asAuditEntryId } from '../audit/audit-entry.js';
import { describeError } from '../errors/describe-error.js';
import type { AccountId } from '../ids.js';
import type { AuditRepository } from '../ports/audit-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type { Timers } from '../ports/timers.js';
import { problemCodeOf } from '../problems/problems.js';

/** Fixed words, because they stand in the audit trail. */
export type SignInFailure =
  | 'wrong-password'
  /** Nobody signs in with the address that was typed. */
  | 'unknown-address'
  | 'account-not-active'
  /** Not looked at. So nobody knows whose address it was. */
  | 'too-many-tries';

interface Stretch {
  readonly why: SignInFailure;
  readonly accountId: AccountId | undefined;
  readonly since: number;
  readonly stopWaiting: () => void;
  count: number;
}

/** How long failures are counted before they become one entry. */
const STRETCH_MS = 60 * 60_000;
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
  add(why: SignInFailure, accountId?: AccountId): void {
    const key = `${why} ${accountId ?? ''}`;
    const known = this.stretches.get(key);
    if (known !== undefined) {
      known.count += 1;
      return;
    }
    const { timers, logger } = this.parts;
    this.stretches.set(key, {
      why,
      accountId,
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
    const { why, accountId, since, count } = stretch;
    try {
      await audit.add({
        id: asAuditEntryId(ids.newId()),
        personId: undefined,
        // Nobody knows who that was. Certainly it was nobody who has shown that the account is theirs.
        accountId: undefined,
        action: 'sign-in-failed',
        details: {
          why,
          ...(accountId === undefined ? {} : { account: accountId }),
          count: Math.min(count, MOST),
          minutes: Math.min(Math.ceil((timers.now() - since) / 60_000), MOST),
        },
      });
    } catch (error) {
      logger.error('Failed sign-ins could not be written into the audit trail', {
        problemCode: problemCodeOf(error),
        why,
        count,
        ...describeError(error),
      });
    }
  }
}
