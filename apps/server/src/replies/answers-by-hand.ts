import {
  ORPHAN_AFTER_MS,
  OneAtATime,
  fingerprintOf,
  formFingerprint,
  hasText,
  isFormWaiting,
  refsNamedIn,
  whatToAct,
  type AccessService,
  type Actor,
  type Clock,
  type JobId,
  type JobRepository,
  type KnownRequest,
  type PastedAnswerRepository,
  type PersonId,
  type ReplyRepository,
  type RequestRef,
  type RequestRepository,
  type TextHash,
} from '@unlisted/core';
import type { LetterDecisions, Started } from '../letters/letter-decisions.js';
import { isOpen, runAnswer } from '../requests/run-answer.js';

export interface AnswersByHandParts {
  readonly access: Pick<AccessService, 'authorise'>;
  readonly answers: Pick<PastedAnswerRepository, 'add' | 'remove' | 'removeLeft'>;
  readonly letterDecisions: Pick<LetterDecisions, 'unlessFree' | 'queueAct'>;
  readonly requests: Pick<RequestRepository, 'load'>;
  readonly replies: Pick<ReplyRepository, 'list' | 'find'>;
  readonly jobs: Pick<JobRepository, 'find'>;
  readonly hash: TextHash;
  readonly clock: Clock;
}

export type AddAnswerResult =
  | Started
  | { readonly ok: false; readonly reason: 'no-such-request' | 'still-waits' | 'same-answer' }
  | {
      readonly ok: false;
      readonly reason: 'which-request';
      readonly refs: readonly string[];
    };

const NO_SUCH_REQUEST = { ok: false, reason: 'no-such-request' } as const;
const LETTERS_CHANGED = { ok: false, reason: 'letters-changed' } as const;
const SAME_ANSWER = { ok: false, reason: 'same-answer' } as const;
const STILL_WAITS = { ok: false, reason: 'still-waits' } as const;

/**
 * "Add an answer": one that came by post, by phone or in the spam, for the removal tool. All that can be said
 * at once is said here, so that the person does not wait for a job to learn it. The job asks it all again,
 * because the tool may have changed since.
 */
export class AnswersByHand {
  /** So that a double press starts one job. */
  private readonly turns = new OneAtATime<PersonId>();

  constructor(private readonly parts: AnswersByHandParts) {}

  /** `sentMyself` is the fingerprint of the letter of this request that the person says they sent. */
  async add(
    actor: Actor,
    personId: PersonId,
    { ref, sentMyself, text }: AnswerToAdd,
  ): Promise<AddAnswerResult> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    return this.turns.run(personId, () =>
      this.addAlone(actor, personId, { ref, sentMyself, text }),
    );
  }

  private async addAlone(
    actor: Actor,
    personId: PersonId,
    { ref: wanted, sentMyself, text }: AnswerToAdd,
  ): Promise<AddAnswerResult> {
    const { answers, clock, letterDecisions, replies, requests } = this.parts;
    const stored = await requests.load(personId);
    const request = stored?.requests.find(({ ref }) => ref === wanted);
    if (stored === undefined || request === undefined) return NO_SUCH_REQUEST;
    const { ref } = request;
    const others = otherCompaniesIn(text, request, stored.requests);
    if (others.length > 0) return { ok: false, reason: 'which-request', refs: others };
    if (await hasText(replies, personId, ref, text)) return SAME_ANSWER;
    const waits = this.whatWaits(request, stored.waiting);
    // Nothing is marked for a letter that is not the one on the screen, or that does not wait any more.
    if (sentMyself !== undefined && waits !== sentMyself) return LETTERS_CHANGED;
    if (sentMyself === undefined && waits !== undefined) return STILL_WAITS;
    const refusal = await letterDecisions.unlessFree(personId);
    if (refusal !== undefined) return refusal;

    // One whose job could not begin must not stand in the way of the same words.
    await answers.removeLeft(new Date(clock.now().getTime() - ORPHAN_AFTER_MS));
    const about =
      sentMyself === undefined
        ? ({ action: 'add-reply' } as const)
        : whatToAct('add-reply', [{ ref, fingerprint: sentMyself }]);
    let added: JobId | undefined;
    let refused: { readonly because: string; readonly for?: JobId } | undefined;
    const started = await letterDecisions.queueAct(actor, personId, about, async (jobId) => {
      const given = { jobId, ref, pastedBy: actor.accountId, pastedAt: clock.now(), text };
      const result = await answers.add(personId, given);
      if (result.added) added = jobId;
      else refused = result;
      return result.added;
    });
    if (started.ok) return started;
    if (added !== undefined) await answers.remove(personId, added);
    return refused === undefined ? started : this.sameAgain(personId, refused);
  }

  /** A second press gets the run of the first one. */
  private async sameAgain(
    personId: PersonId,
    refused: { readonly because: string; readonly for?: JobId },
  ): Promise<AddAnswerResult> {
    if (refused.because === 'no-such-person') return { ok: false, reason: 'no_such_person' };
    const first = refused.for && (await this.parts.jobs.find(personId, refused.for));
    return first !== undefined && isOpen(first) ? { ok: true, run: runAnswer(first) } : SAME_ANSWER;
  }

  /** The fingerprint of the letter or form that the removal tool would take as sent. */
  private whatWaits(
    request: KnownRequest,
    waiting: readonly Parameters<typeof fingerprintOf>[0][],
  ): string | undefined {
    const { hash } = this.parts;
    const { formText, ref, sentAt, state, via } = request;
    if (state !== 'draft') return undefined;
    const letter = waiting.find((each) => each.ref === ref && each.followUp === undefined);
    if (letter !== undefined) return fingerprintOf(letter, hash);
    if (isFormWaiting(request)) return formFingerprint({ ref, formText: formText ?? '' }, hash);
    // It waits, and its text cannot be shown. So nobody can say that they sent exactly that.
    return sentAt === undefined || via === 'form' ? 'not-known' : undefined;
  }
}

export interface AnswerToAdd {
  readonly ref: string;
  readonly text: string;
  readonly sentMyself: string | undefined;
}

/** Those of the requests that the text names, when none of them is to the same company. */
function otherCompaniesIn(
  text: string,
  { brokerKey }: KnownRequest,
  requests: readonly KnownRequest[],
): readonly RequestRef[] {
  const named = new Set(refsNamedIn(text));
  const its = requests.filter(({ ref }) => named.has(ref));
  return its.some((each) => each.brokerKey === brokerKey) ? [] : its.map(({ ref }) => ref);
}
