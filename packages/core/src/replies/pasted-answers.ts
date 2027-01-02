import { describeError } from '../errors/describe-error.js';
import type { PersonId, RequestRef } from '../ids.js';
import type { JobHandler, JobHandlers, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job, JobKind } from '../jobs/job.js';
import type { JobRepository } from '../ports/job-repository.js';
import type { Logger } from '../ports/logger.js';
import type { HandedOver, PastedAnswerRepository } from '../ports/pasted-answer-repository.js';
import { UnreadableReplyError, type ReplyRepository } from '../ports/reply-repository.js';
import type { AddReplyResult, UpstreamGateway, UpstreamRecord } from '../ports/upstream.js';
import type { ReadReply, ReplyKeeper } from './reply-keeper.js';
import type { ReplyContent } from './reply.js';
import { isSameText } from './same-text.js';

export interface PastedAnswersParts {
  readonly answers: PastedAnswerRepository;
  /** No other handler gets what gives an answer to the removal tool. */
  readonly gateway: Pick<UpstreamGateway, 'addReply' | 'readRecord'>;
  readonly keeper: Pick<ReplyKeeper, 'save'>;
  readonly replies: Pick<ReplyRepository, 'list' | 'find'>;
  readonly logger: Logger;
}

const FAILED: JobResult = { outcome: 'failed' };
/** These can change which replies the removal tool knows. */
const ADDS_REPLIES: readonly JobKind[] = ['act', 'read_replies'];

/**
 * An answer that came by post, by phone or in the spam, and that somebody pasted beside its request. The
 * removal tool gets it once, and only a person can have it given again.
 *
 * What the tool recorded is known from its record: it writes one line for each reply. So after an end at any
 * step, the next job that could add such a line looks first whether there is one more than before. If so, the
 * answer is stored from it, without its text. If not, the same text can be pasted again.
 */
export class PastedAnswers {
  constructor(private readonly parts: PastedAnswersParts) {}

  /** The job `act` with `add-reply`. Whatever happens, its text is gone after it. */
  async run(job: Job, hold: JobHold): Promise<JobResult> {
    const { answers, logger } = this.parts;
    const { id: jobId, personId } = job;
    try {
      return await this.give(job, hold);
    } finally {
      await answers.remove(personId, jobId).catch((error: unknown) => {
        logger.warn('The text of an answer could not be deleted yet. It goes with the next job', {
          jobId,
          ...describeError(error),
        });
      });
    }
  }

  /** The same handlers, and before those that can add a reply, this notes what became of older texts. */
  around(handlers: JobHandlers): JobHandlers {
    return Object.fromEntries(
      Object.entries(handlers).map(([kind, handler]) => [
        kind,
        ADDS_REPLIES.some((each) => each === kind)
          ? ({
              run: async (job, hold) => {
                await this.noteWhatIsOpen(job.personId);
                return handler.run(job, hold);
              },
            } satisfies JobHandler)
          : handler,
      ]),
    );
  }

  /**
   * The same queue, which also deletes the text of a job that ended before it had begun. Whoever switches an
   * account off ends its waiting jobs without the queue. The runner tells people of every failed job, so these
   * texts go then at the latest.
   */
  forgetWith(queue: JobRepository): JobRepository {
    return {
      add: (job) => queue.add(job),
      find: (personId, jobId) => queue.find(personId, jobId),
      listNewest: (personId, atMost) => queue.listNewest(personId, atMost),
      claimNext: (claim) => queue.claimNext(claim),
      tryToSave: (except) => queue.tryToSave(except),
      listRunning: () => queue.listRunning(),
      beat: (start) => queue.beat(start),
      finish: async (start, end) => {
        const isSaved = await queue.finish(start, end);
        if (end.state === 'failed') await this.removeLeft();
        return isSaved;
      },
      failAbandoned: async (job, at, failure) => {
        const isSaved = await queue.failAbandoned(job, at, failure);
        await this.removeLeft();
        return isSaved;
      },
      listUntold: () => queue.listUntold(),
      lastTold: (personId, failure, now) => queue.lastTold(personId, failure, now),
      markTold: async (jobId, at) => {
        // First, so that it is done again if the app ends in between.
        await this.removeLeft();
        await queue.markTold(jobId, at);
      },
    };
  }

  /** Call it at every start as well. It never fails: what it could not do is in the log. */
  async removeLeft(): Promise<void> {
    const { answers, logger } = this.parts;
    try {
      const left = await answers.removeLeft();
      if (left > 0) logger.info('Deleted pasted answers whose job is over', { answers: left });
    } catch (error) {
      logger.error(
        'Pasted answers whose job is over could not be deleted. The app tries again after the next job ' +
          'that fails, and at each start',
        describeError(error),
      );
    }
  }

  private async give(job: Job, hold: JobHold): Promise<JobResult> {
    const { answers, gateway, logger } = this.parts;
    const { id: jobId, personId } = job;
    const ref = await answers.refFor(personId, jobId);
    if (ref === undefined) {
      logger.warn('An answer was not noted: its text is not there any more', { jobId });
      return { ...FAILED, failure: 'not-started' };
    }
    const before = linesOf(await gateway.readRecord(personId), ref);
    if (before === undefined) return { ...FAILED, failure: 'letters-changed' };
    if (!(await hold.confirm())) return FAILED;
    // From here on, nobody gets this text a second time.
    const taken = await answers.take(personId, jobId, before.length);
    if (taken === undefined) return { ...FAILED, failure: 'not-started' };
    if (taken === 'same-text') return { ...FAILED, failure: 'same-answer' };
    const { mark, text } = taken;
    if (await hasText(this.parts.replies, personId, ref, text)) {
      await answers.note(personId, mark, true);
      return { ...FAILED, failure: 'same-answer' };
    }
    let result: AddReplyResult | undefined;
    let thrown: unknown;
    try {
      result = await gateway.addReply(personId, { ref, text }, hold.stop);
    } catch (error) {
      thrown = error;
    }
    const handedOver = { mark, ref, repliesBefore: before.length };
    const isRecorded = await this.noteOne(personId, handedOver, {
      record: await gateway.readRecord(personId),
      content: { sender: '', subject: '', text, isCut: false, hasAttachments: false },
      said: result?.recorded === true ? result.reply.kind : undefined,
    });
    logger.info('The removal tool was given an answer that somebody pasted', { jobId, isRecorded });
    if (isRecorded) {
      if (thrown !== undefined) {
        logger.warn('The removal tool failed after it had recorded a pasted answer', {
          jobId,
          ...describeError(thrown),
        });
      }
      return { outcome: 'done' };
    }
    if (result?.recorded === false) return { ...FAILED, failure: result.because };
    throw thrown;
  }

  private async noteWhatIsOpen(personId: PersonId): Promise<void> {
    const { answers, gateway } = this.parts;
    // Most people have none, and then nothing has to read the record.
    const record = await gateway.readRecord(personId);
    const refs = record.requests.map(({ ref }) => ref);
    for (const open of await answers.listHandedOver(personId, refs)) {
      await this.noteOne(personId, open, { record });
    }
  }

  /** Whether the removal tool recorded it. If so, the reply is stored first, and can be stored again. */
  private async noteOne(
    personId: PersonId,
    { mark, ref, repliesBefore }: HandedOver & { readonly ref: RequestRef },
    {
      content,
      record,
      said,
    }: {
      readonly record: UpstreamRecord;
      readonly content?: ReplyContent;
      /** The kind in the tool's own answer, for a record that does not have the line. */
      readonly said?: string | undefined;
    },
  ): Promise<boolean> {
    const { answers } = this.parts;
    const line = linesOf(record, ref)?.[repliesBefore];
    const kind = line?.kind ?? said;
    if (kind !== undefined) {
      const reply: ReadReply = {
        ...{ ref, kind, receivedAt: undefined, letterSentAt: undefined, origin: 'pasted' },
        content,
        ...(line === undefined ? {} : { line: { place: line.place, text: line.text } }),
      };
      await this.store(personId, reply);
    }
    await answers.note(personId, mark, kind !== undefined);
    return kind !== undefined;
  }

  /** That the company answered is stored also when nobody can tell whether the text may be. */
  private async store(personId: PersonId, reply: ReadReply): Promise<void> {
    const { keeper } = this.parts;
    try {
      await keeper.save(personId, [{ mailId: undefined, reply }]);
    } catch (error) {
      if (!(error instanceof UnreadableReplyError)) throw error;
      await keeper.save(personId, [{ mailId: undefined, reply: { ...reply, content: undefined } }]);
    }
  }
}

/** Whether these words are the kept text of a reply to this request, as when a look has fetched them. */
export async function hasText(
  replies: Pick<ReplyRepository, 'list' | 'find'>,
  personId: PersonId,
  ref: RequestRef,
  text: string,
): Promise<boolean> {
  for (const { content, id } of (await replies.list(personId, ref)).replies) {
    if (content !== 'kept') continue;
    const kept = (await replies.find(personId, id))?.content;
    if (typeof kept === 'object' && isSameText(kept.text, text)) return true;
  }
  return false;
}

/** The replies that the tool knows of a request, in their order. Undefined when there is no such request. */
function linesOf({ requests }: UpstreamRecord, wanted: RequestRef) {
  const request = requests.find(({ ref }) => ref === wanted);
  return (
    request &&
    (request.replyLines ?? []).map(({ kind, line }) => ({
      ...{ kind, place: line, text: request.log[line] ?? '' },
    }))
  );
}
