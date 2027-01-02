import type { ShownAccount } from '../audit/shown-entry.js';
import type { FormProblem } from '../ports/upstream.js';
import { MEANING_WORDS, type Meaning, type MeaningWord } from '../replies/meaning.js';
import type {
  ForOwnerOnly,
  NoContentBecause,
  ReplyContent,
  ReplySummary,
} from '../replies/reply.js';
import type { NoLongerHandled } from '../requests/no-longer-handled.js';
import type { WhyNoAnswer } from '../replies/say-meaning.js';
import type { NamedLetter } from './letters.js';
import type { RunAnswer } from './requests.js';
import { route, type IsoTime } from './route.js';
import { id, longText, object, oneOf, optional, type Shape } from './shape.js';

/**
 * What somebody here said that an answer means (#523). It is never the word of the company, so show it with who
 * it was: "You said: ...", "Anna said: ...". What the app itself could tell stays in `ReplyLine.kind`.
 */
export interface SaidAnswer<Word extends MeaningWord = MeaningWord> {
  readonly meaning: Word;
  /** Only the owner of the person gets the names of others. */
  readonly by: ShownAccount;
  /** Undefined when nobody knows. */
  readonly at: IsoTime | undefined;
}
/** What counts for a request now: no answer with a meaning of its own has come since. */
export interface SaidOfRequest extends SaidAnswer<Meaning> {
  readonly replyId: string;
}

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
  /** What somebody said that it means. It stays here when a later answer has ended what it does. */
  readonly said?: SaidAnswer;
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
  /**
   * Whoever asks may say what it means (`sayWhatReplyMeans`). Left out, show no buttons: the app can tell by
   * itself, the company has written again since or has settled the request, or they may not read the answer.
   */
  readonly canSayMeaning?: CanSayMeaning;
}

export interface CanSayMeaning {
  /** Of all that is shown here. Send it back as `seen`, so that nobody speaks about what they did not see. */
  readonly mark: string;
  /**
   * Letters to this company that wait. Show them: with `deleted`, `nothing` or `refused` all of them are taken out,
   * and with `not-sure` the answer that declines to give more details. They do not come back by themselves. While
   * there are some, only the owner can say something.
   */
  readonly takesOut: readonly NamedLetter[];
  /**
   * With `details`, no answer is written, for this reason. Left out when the removal tool is asked for one.
   */
  readonly noAnswerBecause?: WhyNoAnswer;
  /**
   * The removal tool writes nothing more to this company, for this reason. So promise no reminder. What waits for
   * one that is `left-out` still goes, and nothing goes to the others.
   */
  readonly noLongerHandled?: NoLongerHandled;
}

/** What came of it. What somebody said is saved in any case. */
export interface MeaningAnswer {
  readonly said: SaidAnswer;
  /**
   * The job that takes letters out, or that has the answer that declines written. Left out when there is nothing to
   * do. It can still fail with a reason (`RunAnswer.outcome`), and what was said stays.
   */
  readonly run?: RunAnswer;
  /** Only with `details`: none is written, so the person has to answer from their own mailbox. */
  readonly noAnswerBecause?: WhyNoAnswer;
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

/** What the person says a reply means, when the app could not tell. `not-sure` takes back what was said before. */
const meaning = oneOf(...MEANING_WORDS);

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
  /**
   * It counts for this one answer, and only while it is the newest one that is more than a receipt. Refused with
   * `changed-since` when something is not as it was on the screen, also when somebody else has said something
   * meanwhile: load it again. With `only-the-owner` for somebody who may not read the answer, or while a letter
   * waits. With `still-telling`, the removal tool is at work for this request: ask again soon.
   */
  sayWhatReplyMeans: route<MeaningAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/replies/:replyId/meaning',
    access: { person: 'manage' },
    body: object({ meaning, seen: id }),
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
