import { neverChanged, type LinkChange, type LinkRefusal } from '@unlisted/core';
import type { Transaction as PostgresTransaction } from '../accounts/postgres-account-steps.js';
import type { Transaction as SqliteTransaction } from '../accounts/sqlite-account-steps.js';

/**
 * How each database makes a change that a link brings about. It runs inside the step that uses the link up, so
 * either both happen or neither does, and no other change of accounts comes in between. `now` is the time of the
 * step.
 *
 * It gives a reason when the change cannot be made. Then everything that it has done in the step is undone, and
 * the link still works. Whatever it throws undoes the step too. It has to end the links of an account that it
 * changes, with `endLinks`, as every other change of an account does.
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

/** Those of the app. There is none yet, and this does not compile once `LinkChange` has one. */
export const LINK_CHANGES: LinkChanges<LinkChange, LinkRefusal> = {
  sqlite: (_tx, change) => neverChanged(change),
  postgres: (_tx, change) => neverChanged(change),
};
