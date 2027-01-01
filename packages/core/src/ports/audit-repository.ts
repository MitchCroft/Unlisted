import type { AuditEntry, AuditEntryId, NewAuditEntry } from '../audit/audit-entry.js';
import type { AccountId, PersonId } from '../ids.js';

/** An entry that cannot be read: where the damage is, and never what is there. */
export interface AuditDamage {
  /** Undefined where this is damaged as well. */
  readonly id: AuditEntryId | undefined;
  /** The table and the column, for example `audit_event.details`. */
  readonly place: string;
}

export interface AuditTrail {
  /** Newest first. Those of the same moment always come in the same order. */
  readonly entries: readonly AuditEntry[];
  /** What is not among them because it cannot be read. */
  readonly damaged: readonly AuditDamage[];
}

/**
 * Whose entries a page shows: those about a person, or those of an account.
 *
 * Those of an account are about no person. They are what the account did itself, such as signing in, and
 * what has the account in its details, such as a wrong password for it. So a refused sign-in with a name
 * that no account has is in neither.
 */
export type WhoseTrail = { readonly person: PersonId } | { readonly account: AccountId };

/** One entry in its place on a page, also when it cannot be read. */
export type AuditLine =
  | { readonly kind: 'entry'; readonly entry: AuditEntry }
  | {
      readonly kind: 'damaged';
      readonly damage: AuditDamage;
      /** Undefined where this is damaged as well. */
      readonly occurredAt: Date | undefined;
    };

export interface AuditPage {
  /** Newest first, in the same order as `AuditTrail.entries`. */
  readonly lines: readonly AuditLine[];
  /** The page after this one begins `after` it. Undefined when this is the last one. */
  readonly next: AuditEntryId | undefined;
}

/** How often signing in was refused, without at which account or when. */
export interface RefusedSignIns {
  readonly times: number;
  /** Entries that say it happened and not how often, because they are damaged. They are not in `times`. */
  readonly damaged: number;
}

/**
 * Who did what, and when. An entry can be added and read, and it can be removed when whoever runs the app
 * has set a limit. Nothing changes one: there is no method for it, and the database refuses it too,
 * whatever part of the app asks.
 *
 * An entry stays when the person or the account that it names is deleted. Their ids are random, so it
 * then says only that there was somebody. It does not check who may see what: ask `AccessService` first.
 */
export interface AuditRepository {
  /**
   * Writes the entry down with the time of the app's clock. Fails with an `AuditEntryError` when it is not
   * exactly as `AUDIT_ACTIONS` says, so that nothing that somebody typed gets in (`checkAuditEntry`). It
   * also fails when there is an entry with this id.
   */
  add(entry: NewAuditEntry): Promise<void>;
  /**
   * Everything that is about this person, and nothing about another one. That can be thousands, so a page of
   * the app asks `page`.
   */
  list(personId: PersonId): Promise<AuditTrail>;
  /**
   * The next entries after the one with the id `after`, or the newest ones without it. `limit` is how many,
   * at least 1. Each entry comes once in a row of pages, also when others are written in between: those are
   * newer, so they are on the first page of the next look.
   *
   * Undefined when `after` is not an entry of the same person or account. So the answer is the same for one
   * of somebody else, for one that was made up, and for one that a limit has removed.
   */
  page(whose: WhoseTrail, limit: number, after?: AuditEntryId): Promise<AuditPage | undefined>;
  /** All that are still there, or only those written at this time or later. */
  countRefusedSignIns(since?: Date): Promise<RefusedSignIns>;
  /**
   * For a limit that whoever runs the app has set. Without one, nothing may call this: entries stay.
   *
   * Removes the entries that are older than so many days, and answers with how many these were. The days
   * count back as `removableBefore` says, so a clock that jumps ahead does not remove what is newer. Fails,
   * and removes nothing, when the days are not from 7 to 36,500 whole days. An entry from before 2026 stays,
   * because its time cannot be right.
   */
  removeOlderThan(days: number): Promise<number>;
}
