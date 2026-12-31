import {
  UnreadableSendingError,
  type Job,
  type JobRepository,
  type LetterInDoubt,
  type PersonId,
  type SendingRepository,
  type StoredSending,
} from '@unlisted/core';
import { isOpen } from '../requests/run-answer.js';

export interface LastSendParts {
  readonly sendings: Pick<SendingRepository, 'find' | 'findLast' | 'listInDoubt'>;
  readonly jobs: Pick<JobRepository, 'find'>;
}

/** The send that a page is about, and what nobody knows yet. */
export interface LastSend {
  /** Undefined when there was none, or it cannot be read. */
  readonly sending: StoredSending | 'unreadable' | undefined;
  /** Its job, as long as that is known. */
  readonly job: Job | undefined;
  /** Its job waits or runs, so nobody has to say anything yet. */
  readonly isAtWork: boolean;
  /** Of all sends of the person. */
  readonly inDoubt: readonly LetterInDoubt[];
}

/**
 * The last send of a person. When a letter of an earlier one is still in doubt, it is that one: nothing else
 * goes before somebody has said what became of it.
 */
export async function lastSend(
  { jobs, sendings }: LastSendParts,
  personId: PersonId,
): Promise<LastSend> {
  const look = async (): Promise<LastSend> => {
    const inDoubt = await sendings.listInDoubt(personId);
    const [first] = inDoubt;
    const sending = await unlessDamaged(
      first === undefined ? sendings.findLast(personId) : sendings.find(personId, first.sendId),
    );
    const jobId = sending === 'unreadable' ? first?.jobId : sending?.jobId;
    const job = jobId === undefined ? undefined : await jobs.find(personId, jobId);
    return { sending, job, isAtWork: job !== undefined && isOpen(job), inDoubt };
  };
  const seen = await look();
  // Its job can have saved the end and stopped between two of these reads.
  const mayBeOld =
    !seen.isAtWork &&
    (seen.sending === 'unreadable' ||
      (seen.sending !== undefined && seen.sending.ended === undefined));
  return mayBeOld ? look() : seen;
}

async function unlessDamaged(
  read: Promise<StoredSending | undefined>,
): Promise<StoredSending | 'unreadable' | undefined> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof UnreadableSendingError) return 'unreadable';
    throw error;
  }
}
