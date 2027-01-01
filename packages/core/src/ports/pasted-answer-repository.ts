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

/** What came of it when a pasted answer and its job were to be saved. */
export interface SameTextBefore {
  readonly result: 'same-text';
  /** The job that the same words wait for. Left out when the removal tool has them already. */
  readonly for?: JobId;
}

/**
 * Pasted answers on their way to the removal tool, and which ones it got. It does not check who may do what:
 * ask `AccessService` first. Everything here goes when the person is deleted. Errors never repeat a text.
 *
 * `SendingRepository.act` adds one, in one step with its job. So no text is here without a job that gives it
 * to the tool. Should there be one all the same, or one whose job has ended, it keeps no new one out.
 *
 * **Each text is given once.** It is here until `take` gives it out, which deletes it and remembers only a hash
 * in the same step. So whoever has a text is the only one, wherever the app ends after that.
 */
export interface PastedAnswerRepository {
  /** Which request the text for this job is about. Undefined when there is none. */
  refFor(personId: PersonId, jobId: JobId): Promise<RequestRef | undefined>;
  /**
   * Gives the text out and deletes it. `same-text` when the removal tool was given these words for this request
   * before: then it is deleted as well. Undefined when there is none for this job, or none that can be read.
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
  /** Deletes, of everybody, each text whose job has ended or is not there. Answers with how many that were. */
  removeLeft(): Promise<number>;
}
