import type { PersonId } from '../ids.js';

/** How large the record of each person is, without reading it. */
export interface RecordSizes {
  /** From more bytes than this on, the app reads none, and nothing works for that person any more. */
  readonly limitBytes: number;
  /**
   * In bytes. Undefined when there is no record yet. Fails when the folder of the person cannot be used, or
   * the disk does not answer.
   */
  sizeOf(personId: PersonId): Promise<number | undefined>;
}
