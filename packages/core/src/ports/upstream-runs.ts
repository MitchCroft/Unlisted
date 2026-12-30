import type { PersonId } from '../ids.js';

/** What a look at the record in a person's folder gave. */
export type RecordSeen =
  /** Of the record, as `UpstreamRecord.fingerprint`. Undefined when there is none. */
  | { readonly fingerprint: string | undefined }
  /** Why it cannot be read. */
  | { readonly error: unknown };

/**
 * Is told of every call of upstream, with the record as it is right before and right after it. Whoever
 * calls upstream tells it, and waits for nothing but the disk in between. So whatever changes the record
 * at any other time was not upstream (docs/design.md, isolation rule 7).
 */
export interface UpstreamRuns {
  /** Throws when upstream must not work on this record. Then the call is not made. */
  starts(personId: PersonId, fingerprint: string | undefined): void;
  /**
   * After each call that was made, however it ended. When upstream was cut off, only once its process has
   * ended, because it can write until then.
   */
  ended(personId: PersonId, left: RecordSeen): void;
}
