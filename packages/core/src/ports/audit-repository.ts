import type { AuditEntry, AuditEntryId, NewAuditEntry } from '../audit/audit-entry.js';
import type { PersonId } from '../ids.js';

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
  /** Everything that is about this person, and nothing about another one. */
  list(personId: PersonId): Promise<AuditTrail>;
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
