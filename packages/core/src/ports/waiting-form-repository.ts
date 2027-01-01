import type { PersonId, RequestRef } from '../ids.js';
import type { WaitingForm } from './upstream.js';

/** A form as the removal tool listed it. */
export interface ListedForm {
  readonly form: WaitingForm;
  /** `formFingerprint` of the text that waited for it at that moment. */
  readonly fingerprint: string;
}

/**
 * The forms that wait for each person, from the last job that listed them. They hold details of the person.
 * It does not check who may see what: ask `AccessService` first. They go when the person is deleted.
 */
export interface WaitingFormRepository {
  /** In place of all that were there. False when there is no such person. */
  save(personId: PersonId, forms: readonly ListedForm[]): Promise<boolean>;
  /** Undefined when none is there, and when it cannot be read. The next job that lists them repairs it. */
  find(personId: PersonId, ref: RequestRef): Promise<ListedForm | undefined>;
}
