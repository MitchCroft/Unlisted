import type { AccountId, PersonId } from '../ids.js';
import { Allowance } from '../limits/allowance.js';
import type { Timers } from '../ports/timers.js';

const HOUR = 60 * 60_000;

/** So many at once, and then one more each time a part of an hour has passed. */
export const MAILBOX_TRIES = {
  ofPerson: { atOnce: 10, inMs: HOUR },
  ofAccount: { atOnce: 20, inMs: HOUR },
  ofAll: { atOnce: 60, inMs: HOUR },
} as const;

const EVERYBODY = 'everybody';

/**
 * How often mail servers are asked: each try looks up at most two names and signs in at most twice. Without
 * a limit, somebody could try one password after another on a mail server with this app, or ask which names
 * there are in the network of whoever runs it. An account can add any number of people, and somebody can
 * have many accounts, so it counts for each person, each account and everybody.
 *
 * It counts in the memory of this process. A restart clears it, and two processes count by themselves.
 */
export class MailboxTries {
  private readonly ofPerson = allowance(MAILBOX_TRIES.ofPerson);
  private readonly ofAccount = allowance(MAILBOX_TRIES.ofAccount);
  private readonly ofAll = allowance(MAILBOX_TRIES.ofAll);

  constructor(private readonly timers: Pick<Timers, 'now'>) {}

  /** Takes a try. When there is none, it takes nothing and gives the seconds until there is one. */
  take(accountId: AccountId, personId: PersonId): number | undefined {
    const now = this.timers.now();
    const each = [
      [this.ofPerson, personId],
      [this.ofAccount, accountId],
      [this.ofAll, EVERYBODY],
    ] as const;
    const waitMs = Math.max(...each.map(([its, key]) => its.waitFor(key, now)));
    if (waitMs > 0) return Math.ceil(waitMs / 1000);
    for (const [its, key] of each) its.take(key, now);
    return undefined;
  }
}

const allowance = ({ atOnce, inMs }: { readonly atOnce: number; readonly inMs: number }) =>
  new Allowance(atOnce, inMs);
