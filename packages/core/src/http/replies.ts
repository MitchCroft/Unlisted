import type { FormProblem } from '../ports/upstream.js';
import type {
  ForOwnerOnly,
  NoContentBecause,
  ReplyContent,
  ReplySummary,
} from '../replies/reply.js';
import type { RunAnswer } from './requests.js';
import { route, type IsoTime } from './route.js';
import { id, longText, object, oneOf, optional, type Meant, type Shape } from './shape.js';

export interface ReplyLine {
  readonly id: string;
  readonly ref: string;
  readonly company: string;
  readonly receivedAt: IsoTime;
  /** What the removal tool took it to mean, in its own word. It can be a new word. */
  readonly kind: ReplySummary['kind'];
  readonly isRead: boolean;
  /** Nobody can tell what it asks for, so somebody has to read it. */
  readonly waitsToBeRead: boolean;
  /**
   * `for-owner-only`: what it says can be about anything, so nobody but the owner gets it (#474). A helper
   * also gets no subject of it.
   */
  readonly text: 'kept' | 'pasted' | NoContentBecause | ForOwnerOnly;
  /**
   * Another reply to the same request says the same, and not both came from the mailbox with their text. So both
   * can be one reply of the company.
   */
  readonly mayBeTwice?: true;
}

/** A stranger wrote it: show it as plain text, and follow no link in it. */
export interface ReplyAnswer extends ReplyLine {
  readonly content: ReplyContent | undefined;
  /**
   * Nothing but the text of the mail names the request, so the rest of it can be about something else. Only
   * the owner of the person gets such a text, and with it this.
   */
  readonly namedOnlyInText?: true;
  /** Of words that somebody pasted, to send back as `insteadOf` with a change. */
  readonly textMark?: string;
  /** The removal tool wrote an answer, and knows no address for it. The person can send it. Not told yet. */
  readonly answerToSendByHand: { readonly subject: string; readonly text: string } | undefined;
}

export interface RepliesAnswer {
  /** The newest first. */
  readonly replies: readonly ReplyLine[];
  /** Replies that are there and cannot be read. */
  readonly damagedReplies: number;
  /** The newest look into the mailbox, also one that is on. Undefined when there was none lately. */
  readonly look: RunAnswer | undefined;
  /**
   * Mail that changed nothing in the last look. It can be about anything, so only the owner of the person gets
   * the subjects, to find it in the mailbox. They are kept for a day at most, and not when the app starts
   * again, so there can be a number without them.
   */
  readonly unclearMail: {
    readonly count: number;
    readonly subjects: readonly string[] | undefined;
  };
  /** Nobody can tell whether texts may be kept. Choosing again repairs it. */
  readonly choiceIsDamaged: boolean;
}

const meaning = oneOf('done', 'no-record', 'identity', 'details', 'refused', 'form', 'nothing');
/** What the person says a reply means, when the app could not tell. */
export type ReplyMeaning = Meant<typeof meaning>;

/** As long as the longest text that is kept of a mail. */
const pasted = longText(100_000);

const formProblem: Shape<FormProblem> = oneOf('demands-id', 'broken', 'asks-for-more', 'try-again');

const url = '/api/people/:personId/replies/:replyId';

export const replyRoutes = {
  replies: route<RepliesAnswer>()({
    method: 'GET',
    url: '/api/people/:personId/replies',
    access: { person: 'view' },
    query: object({ show: optional(oneOf('to-read')) }),
  }),
  /** "Check now". One that is on already is not started twice. */
  lookForReplies: route<RunAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/replies/look',
    access: { person: 'manage' },
  }),
  /**
   * "I looked myself, there is no answer": reminders do not wait any more for this look, which failed
   * (`LettersToCheck.failedLook`). The next look that fails ends that. Refused with `another-look` when it is
   * not the last look any more, or still on.
   */
  lookedMyself: route<undefined>()({
    method: 'POST',
    url: '/api/people/:personId/replies/looked-myself',
    access: { person: 'manage' },
    ownerOnly: true,
    body: object({ look: id }),
  }),
  reply: route<ReplyAnswer>()({ method: 'GET', url, access: { person: 'view' } }),
  markReplyRead: route<undefined>()({
    method: 'POST',
    url: '/api/people/:personId/replies/:replyId/read',
    access: { person: 'manage' },
  }),
  sayWhatReplyMeans: route<RunAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/replies/:replyId/meaning',
    access: { person: 'manage' },
    body: object({ meaning }),
  }),
  /**
   * Words for the history only. The removal tool never gets them. They take the place of words that were
   * pasted before, and never of a text from the mailbox (`has-text`).
   *
   * `insteadOf` is the `textMark` of the words that the page showed, and left out when it showed none. If others
   * are there by now, nothing changes (`text-changed`). Show those, and send the mark of them after that.
   */
  pasteReplyText: route<ReplyAnswer>()({
    takesLongText: true,
    method: 'PUT',
    url: '/api/people/:personId/replies/:replyId/text',
    access: { person: 'manage' },
    body: object({ text: pasted, insteadOf: optional(id) }),
  }),
  /**
   * "Add an answer": one that came by post, by phone or in the spam. The removal tool gets it once, and nobody
   * can say before what it makes of it. For a person with a mailbox, offer "Check now" first: what is found
   * there as well counts twice.
   *
   * Refused with `still-waits` while the letter or form of the request waits here. Ask "Did you send this
   * yourself?" and show that letter. After a yes, send the same again with its fingerprint as `sentMyself`.
   * After a no, send nothing. The answer may belong to another request.
   */
  addReply: route<RunAnswer>()({
    takesLongText: true,
    method: 'POST',
    url: '/api/people/:personId/requests/:ref/reply',
    access: { person: 'manage' },
    body: object({ text: pasted, sentMyself: optional(id) }),
  }),
  /** "I submitted it." */
  sayFormSubmitted: route<RunAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/requests/:ref/form-submitted',
    access: { person: 'manage' },
    body: object({ fingerprint: id }),
  }),
  /**
   * `demands-id` only while `FormAnswer.canDemandId`, `try-again` with `RequestAnswer.formOnHold`, and the
   * others unless they are in `FormAnswer.toldThem`.
   */
  reportForm: route<RunAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/requests/:ref/form-problem',
    access: { person: 'manage' },
    body: object({ problem: formProblem, fingerprint: id }),
  }),
} as const;
