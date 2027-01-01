import type { AccountId, JobId, PersonId, RequestRef } from '../ids.js';

/** An answer that somebody pasted, for the job that gives it to the removal tool. */
export interface PastedAnswer {
  /** The one job that it is for. */
  readonly jobId: JobId;
  readonly ref: RequestRef;
  readonly pastedBy: AccountId;
  readonly pastedAt: Date;
  /** A stranger wrote it: it goes into no log, no error and no argument of a job. */
  readonly text: string;
}

/** Given to the removal tool, and nobody has noted yet whether it recorded it. */
export interface HandedOver {
  /** Stands for this text at this request. It tells nothing of the text. */
  readonly mark: string;
  /** So many replies to the request the tool knew before. */
  readonly repliesBefore: number;
}

/**
 * Pasted answers on their way to the removal tool, and which ones it got. It does not check who may do what:
 * ask `AccessService` first. Everything here goes when the person is deleted. Errors never repeat a text.
 *
 * **Each text is given once.** It is here until `take` gives it out, which deletes it and remembers only a hash
 * in the same step. So whoever has a text is the only one, wherever the app ends after that.
 */
export interface PastedAnswerRepository {
  /**
   * `same-text` when the removal tool got these words for this request before, or when they wait here for
   * another job, which `for` then names. Spaces, line breaks and capital letters make no difference. Words of
   * which nobody knows whether the tool recorded them can be added: `listHandedOver` tells before they go.
   */
  add(
    personId: PersonId,
    answer: PastedAnswer,
  ): Promise<
    | { readonly added: true }
    | { readonly added: false; readonly because: 'no-such-person' }
    | { readonly added: false; readonly because: 'same-text'; readonly for?: JobId }
  >;
  /** Which request the text for this job is about. Undefined when there is none. */
  refFor(personId: PersonId, jobId: JobId): Promise<RequestRef | undefined>;
  /**
   * Gives the text out and deletes it. `same-text` as in `add`: then it is deleted as well. Undefined when
   * there is none for this job, or none that can be read.
   */
  take(
    personId: PersonId,
    jobId: JobId,
    repliesBefore: number,
  ): Promise<{ readonly text: string; readonly mark: string } | 'same-text' | undefined>;
  /** Those of which nobody knows what became of them, by these requests. */
  listHandedOver(
    personId: PersonId,
    refs: readonly RequestRef[],
  ): Promise<readonly (HandedOver & { readonly ref: RequestRef })[]>;
  /** What became of it. One that was not recorded can be pasted again. */
  note(personId: PersonId, mark: string, isRecorded: boolean): Promise<void>;
  /** Deletes the text for this job, if it is still here. */
  remove(personId: PersonId, jobId: JobId): Promise<void>;
  /**
   * Deletes, of everybody, each text whose job has ended, and each that is from before `orphansBefore` and
   * has no job. Answers with how many that were.
   */
  removeLeft(orphansBefore: Date): Promise<number>;
}
