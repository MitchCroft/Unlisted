import type { MailProblem, SendResult, WaitingLetter } from '../ports/upstream.js';
import type { ProblemCode } from '../problems/problems.js';
import type { RunAnswer } from './requests.js';
import { route } from './route.js';
import type { IsoTime } from './session.js';
import { id, list, object, oneOf, optional, text, wholeNumber, yesOrNo } from './shape.js';

/** Names one letter: a request can have several. */
export interface LetterName {
  readonly ref: string;
  /** Left out, it is the first letter. */
  readonly followUp?: string;
}

export interface WaitingLetterAnswer
  extends LetterName, Pick<WaitingLetter, 'kind' | 'to' | 'subject' | 'text' | 'byHandOnly'> {
  readonly company: string;
  readonly law: string | undefined;
  /** Of exactly this letter. Send it back to say which one was on the screen. */
  readonly fingerprint: string;
  /** The same text went to the same address before. */
  readonly wentAlready: { readonly at: IsoTime | undefined } | undefined;
}

/** Why "Send" is off. */
export type WhyNotSend =
  | 'only-the-owner'
  | 'no-consent'
  | 'no-mailbox'
  | 'mailbox-not-tested'
  | 'letters-on-their-way'
  | 'open-question'
  | 'on-hold';

export interface LettersToCheck {
  /** Send both back with the approval: it counts for this list and these details only. */
  readonly listVersion: string;
  readonly detailsVersion: number;
  readonly letters: readonly WaitingLetterAnswer[];
  /** False for a person who lives where letters cannot be written yet. */
  readonly hasLetters: boolean;
  /** First letters above what is left today wait, and need another approval. */
  readonly today: { readonly limit: number; readonly left: number };
  readonly whyNotSend: WhyNotSend | undefined;
  readonly damaged: number;
}

export interface NamedLetter extends LetterName {
  readonly company: string;
}

/** The last time that somebody pressed "Send". */
export type Sending =
  | { readonly state: 'none' }
  | { readonly state: 'waiting' | 'running'; readonly done: number; readonly of: number }
  | SendingEnded;

export interface SendingEnded {
  readonly state: 'ended';
  readonly at: IsoTime;
  readonly went: readonly NamedLetter[];
  readonly notDelivered: readonly NamedLetter[];
  /** Those of `notDelivered` whose address may well be right. */
  readonly doubtful: readonly NamedLetter[];
  /** The mail server did not take them. They still wait. */
  readonly refused: readonly NamedLetter[];
  /** Refused when the mail server was asked, before anything went. They still wait. */
  readonly refusedWhenAsked: readonly NamedLetter[];
  readonly setAside: readonly NamedLetter[];
  readonly stillWait: number;
  readonly stopped:
    | {
        readonly why: SendStop;
        readonly problemCode: ProblemCode;
        /** The letter that it was at. */
        readonly letter: NamedLetter | undefined;
      }
    | undefined;
  /**
   * Nobody knows whether these went. Until each has an answer, nothing is written or sent. With
   * `cannot-tell` it is still open: the person then has to choose what counts.
   */
  readonly open: readonly (NamedLetter & { readonly said: 'nothing' | 'cannot-tell' })[];
  readonly mayHaveGone: SendResult['mayHaveGone'];
}

/** `no-consent`: it was taken back, or was for other details. It has to be approved again. */
export type SendStop = MailProblem | 'no-consent';

export interface SentLetterAnswer extends LetterName, Pick<WaitingLetter, 'kind' | 'text'> {
  /** Undefined where the app was not there when it went. */
  readonly to: string | undefined;
  readonly subject: string | undefined;
}

export interface SentLine extends LetterName {
  readonly company: string;
  readonly at: IsoTime | undefined;
  readonly kind: WaitingLetter['kind'];
  /** A form is something that the person submitted. The app never sent it. */
  readonly how: 'mail' | 'by-hand' | 'form';
}

const letterName = { ref: id, followUp: optional(id) };
const shown = object({ ...letterName, fingerprint: id });
/** More than there are companies. */
const MOST_LETTERS = 2000;

export const letterRoutes = {
  letters: route<LettersToCheck>()({
    method: 'GET',
    url: '/api/people/:personId/letters',
    access: { person: 'view' },
  }),
  /**
   * Approves exactly these letters, once. `letters` and `setAside` together are the whole list. If anything
   * is different by now, nothing goes. A second press starts nothing, and gets the same answer.
   */
  sendLetters: route<Sending>()({
    method: 'POST',
    url: '/api/people/:personId/letters/send',
    access: { person: 'manage' },
    body: object({
      listVersion: id,
      basedOn: wholeNumber(0, 2_147_483_647),
      letters: list(shown, MOST_LETTERS),
      setAside: list(shown, MOST_LETTERS),
      /** For this time only: do not ask the mail server first. */
      sendAllTheSame: optional(yesOrNo),
    }),
  }),
  sending: route<Sending>()({
    method: 'GET',
    url: '/api/people/:personId/letters/sending',
    access: { person: 'view' },
  }),
  /** What became of letters that nobody knows about. `send-again` and `count-as-sent` end the question. */
  sayWhatWent: route<Sending>()({
    method: 'POST',
    url: '/api/people/:personId/letters/open',
    access: { person: 'manage' },
    body: object({
      letters: list(object(letterName), MOST_LETTERS),
      said: oneOf('went', 'did-not-go', 'cannot-tell', 'send-again', 'count-as-sent'),
    }),
  }),
  /** Leaves these companies out from now on. Used for all that the mail server refused, in one step. */
  setAsideLetters: route<RunAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/letters/set-aside',
    access: { person: 'manage' },
    body: object({ letters: list(object(letterName), MOST_LETTERS) }),
  }),
  /** The person sent it from their own mailbox. */
  markLetterSent: route<RunAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/letters/sent',
    access: { person: 'manage' },
    body: shown,
  }),
  /** Everything that went, the newest first. */
  sentLetters: route<{ readonly sent: readonly SentLine[]; readonly damaged: number }>()({
    method: 'GET',
    url: '/api/people/:personId/letters/sent',
    access: { person: 'view' },
    query: object({ search: optional(text(200, 0)) }),
  }),
} as const;
