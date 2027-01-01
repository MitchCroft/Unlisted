import {
  OneAtATime,
  fingerprintOf,
  formFingerprint,
  hasText,
  isFormWaiting,
  refsNamedIn,
  whatToAct,
  withoutPageBreaks,
  type AccessService,
  type Actor,
  type KnownRequest,
  type PastedAnswerRepository,
  type PersonId,
  type ReplyRepository,
  type RequestRef,
  type RequestRepository,
  type TextHash,
} from '@unlisted/core';
import type { LetterDecisions, Started } from '../letters/letter-decisions.js';

export interface AnswersByHandParts {
  readonly access: Pick<AccessService, 'authorise'>;
  readonly answers: Pick<PastedAnswerRepository, 'removeLeft'>;
  readonly letterDecisions: Pick<LetterDecisions, 'unlessFree' | 'queueAnswer'>;
  readonly requests: Pick<RequestRepository, 'load'>;
  readonly replies: Pick<ReplyRepository, 'list' | 'find'>;
  readonly hash: TextHash;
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
      this.addAlone(actor, personId, { ref, sentMyself, text: withoutPageBreaks(text) }),
    );
  }

  private async addAlone(
    actor: Actor,
    personId: PersonId,
    { ref: wanted, sentMyself, text }: AnswerToAdd,
  ): Promise<AddAnswerResult> {
    const { answers, letterDecisions, replies, requests } = this.parts;
    const stored = await requests.load(personId);
    const request = stored?.requests.find(({ ref }) => ref === wanted);
    if (stored === undefined || request === undefined) return NO_SUCH_REQUEST;
    const { ref } = request;
    const others = otherCompaniesIn(text, request, stored.requests);
    if (others.length > 0) return { ok: false, reason: 'which-request', refs: others };
    if (await hasText(replies, personId, ref, text)) return SAME_ANSWER;
    const waits = this.whatWaits(request, stored.waiting);
    // Nothing is marked for a letter that is not the one on the screen, or that does not wait any more.
    if (sentMyself !== undefined && waits?.fingerprint !== sentMyself) return LETTERS_CHANGED;
    if (sentMyself === undefined && waits !== undefined) return STILL_WAITS;
    const refusal = await letterDecisions.unlessFree(personId);
    if (refusal !== undefined) return refusal;

    // A text whose job could not begin is of no use to anybody.
    await answers.removeLeft();
    const about =
      sentMyself === undefined
        ? ({ action: 'add-reply' } as const)
        : whatToAct('add-reply', [{ ref, fingerprint: sentMyself }]);
    return letterDecisions.queueAnswer(actor, personId, about, { ref, text });
  }

  /** The letter or form that the removal tool would take as sent. Without a fingerprint, no page can show it. */
  private whatWaits(
    request: KnownRequest,
    waiting: readonly Parameters<typeof fingerprintOf>[0][],
  ): { readonly fingerprint: string | undefined } | undefined {
    const { hash } = this.parts;
    const { formText, ref, sentAt, state, via } = request;
    if (state !== 'draft') return undefined;
    const letter = waiting.find((each) => each.ref === ref && each.followUp === undefined);
    if (letter !== undefined) return { fingerprint: fingerprintOf(letter, hash) };
    if (isFormWaiting(request)) {
      return { fingerprint: formFingerprint({ ref, formText: formText ?? '' }, hash) };
    }
    // It waits, and its text cannot be shown. So nobody can say that they sent exactly that.
    return sentAt === undefined || via === 'form' ? { fingerprint: undefined } : undefined;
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
