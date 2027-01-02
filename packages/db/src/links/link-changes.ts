import type { AddAccountByLink, LinkChange, LinkRefusal, NewLocalAccount } from '@unlisted/core';
import {
  addAccount as addPostgresAccount,
  setPassword as setPostgresPassword,
  type Transaction as PostgresTransaction,
} from '../accounts/postgres-account-steps.js';
import {
  addAccount as addSqliteAccount,
  setPassword as setSqlitePassword,
  type Transaction as SqliteTransaction,
} from '../accounts/sqlite-account-steps.js';

/**
 * How each database makes a change that a link brings about. It runs inside the step that uses the link up, so
 * either both happen or neither does, and no other change of accounts comes in between. `now` is the time of the
 * step.
 *
 * It gives a reason when the change cannot be made. Then everything that it has done in the step is undone, and
 * the link still works. Whatever it throws undoes the step too. It has to end the links of an account that it
 * changes, with `endLinks`, as every other change of an account does. One that gives a new password also has to
 * end the sessions, and on Postgres to hold the account first of all, so that a sign-in with the old password that
 * is going on leaves no session. `setPassword` does all of that.
 */
export interface LinkChanges<Change, Refusal extends string> {
  /** Without waiting for anything: SQLite takes no step that waits. */
  readonly sqlite: (tx: SqliteTransaction, change: Change, now: Date) => Refusal | undefined;
  readonly postgres: (
    tx: PostgresTransaction,
    change: Change,
    now: Date,
  ) => Promise<Refusal | undefined>;
}

/** One of these does not compile while `LinkChange` has a change that it does not make. */
export const LINK_CHANGES: LinkChanges<LinkChange, LinkRefusal> = {
  sqlite(tx, change, now) {
    switch (change.kind) {
      case 'add-account':
        return addSqliteAccount(tx, accountOf(change), now) === 'added' ? undefined : TAKEN;
      case 'set-password':
        return setSqlitePassword(tx, change.accountId, change.passwordHash)
          ? undefined
          : NO_PASSWORD;
    }
  },
  async postgres(tx, change, now) {
    switch (change.kind) {
      case 'add-account':
        return (await addPostgresAccount(tx, accountOf(change), now)) === 'added'
          ? undefined
          : TAKEN;
      case 'set-password': {
        const isSet = await setPostgresPassword(tx, change.accountId, change.passwordHash);
        return isSet ? undefined : NO_PASSWORD;
      }
    }
  },
};

/** Whoever has the link is told the same, in whichever way the other one signs in. */
const TAKEN = 'address-has-account';
const NO_PASSWORD = 'no-password';

/** What a link adds is never an admin. */
const accountOf = ({ kind: _, accountId, ...more }: AddAccountByLink): NewLocalAccount => ({
  ...more,
  id: accountId,
  role: 'user',
});
