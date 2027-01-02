import type { SendResult, WaitingLetter } from '../ports/upstream.js';
import type { ProblemCode } from '../problems/problems.js';
import type { OldDetails } from '../requests/old-details.js';
import type { LeftToday } from '../sending/daily-limit.js';
import { ANSWERS, type Said, type SendStop } from '../sending/sending.js';
import type { LetterAction } from '../sending/undone-decisions.js';
import type { RunAnswer } from './requests.js';
import { route, type IsoTime } from './route.js';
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
  /**
   * The same text went to this company before, maybe to another address. Say so: whoever approves it sends it
   * twice.
   */
  readonly wentAlready:
    | {
        readonly at: IsoTime | undefined;
        /** That one only counts as sent, as in `SentLetterAnswer`. */
        readonly countedAsSent?: true;
      }
    | undefined;
  /**
   * Something went for this request before, and the company has another address since: that is `to`. So this
   * letter goes once more, to there, and "Send" takes it along. The removal tool cannot leave it out, and the
   * server refuses to set it aside: offer no button for that, and say so. `at` is when that first one went, or
   * since when it only counts as sent.
   */
  readonly goesAgain?: { readonly at: IsoTime; readonly countedAsSent?: true };
  /**
   * The person's details changed after it was written, and it still has the old ones. Say so, with what changed.
   * It goes as it is. When `isCertain` is false, say only that nobody can tell. With `isBehind`, the newest details
   * have not reached the removal tool: no letter goes from here until they have, but somebody can send it by hand.
   */
  readonly oldDetails?: OldDetails;
  /**
   * Only for a follow-up: its subject has an earlier name, because it continues that of the first letter. That can
   * be so although the text has the name of now. Say it, and offer nothing for it: the next one would have the same
   * subject, and with another one the company may not see that the letters belong together.
   */
  readonly subjectHasOldName?: true;
  /**
   * Somebody set it aside, or said "I sent this myself" (`mark-sent`), and that did not get done, so it still
   * waits. Say so, and offer the same again. "Send" takes it along. After `mark-sent`, it goes only with
   * `mayArriveTwice`, and the server asks for that (`may-arrive-twice`).
   */
  readonly didNotWork?: LetterAction;
  /**
   * Only for a reminder: the company did answer, and the app could not tell what the answer means
   * (`isNotClear`). `at` is when the newest such answer came. The letter says nothing of it, so say it beside
   * the letter, also where somebody sends it by hand, and in the last question. It can be sent all the same.
   */
  readonly answeredUnclearly?: { readonly at: IsoTime };
  /**
   * The removal tool has no checked way to reach this company for this place, so "Send" leaves it here. Do not
   * count it among those that go, and do not ask for it. It can find a way before the next send, and then it goes
   * with the others: so name it among `letters` all the same, and tell of that.
   */
  readonly notCovered?: true;
}

/** Why "Send" is off, the first thing to do something about first. */
export type WhyNotSend =
  | 'only-the-owner'
  | 'letters-on-their-way'
  | 'on-hold'
  /** The letters wait for somebody's OK. Say that, and not that something failed. */
  | 'no-consent'
  | 'open-question'
  /**
   * The removal tool is being told what went, or what somebody set aside or sent by hand. That takes a moment.
   * If it does not work for what went, somebody can close it: see `Sending`.
   */
  | 'still-telling'
  | 'no-mailbox'
  /** There is no mailbox, and the owner chose that. Nothing is wrong, so offer the steps for it first. */
  | 'sends-by-hand'
  /** It did not pass its test as it is saved now, or needs another password. */
  | 'mailbox-not-ready'
  /** Some letters cannot be read (`damaged`). The next job that reads the folder repairs that. */
  | 'unreadable'
  /**
   * The removal tool does not have the details of now, so a send would stop. While an `update_profile` or
   * `prepare` job is open, that is being done. Otherwise it was cut off, or an admin said "use what is there":
   * offer one press, `takeOutNotChosen`, which hands them over first. Then load the letters again.
   */
  | 'folder-behind'
  /**
   * The last send stopped because a first letter waits for a company that is not chosen any more. Another
   * one would stop as well. `takeOutNotChosen` takes such letters out. Then load the letters again.
   *
   * Also while the job that takes them out is open, such as right after somebody chose fewer companies. Then
   * `takeOutNotChosen` answers with that job, or with the one that waits behind it.
   * And after that job failed, until a later `prepare` is done.
   *
   * The app cannot say which letters these are, and otherwise learns only from a send that there are any.
   */
  | 'not-chosen';

export interface LettersToCheck {
  /**
   * Send these four back with the approval, as they came: it counts for this list, these details, this
   * agreement and this mailbox only. The last two are undefined when there is none, and for somebody who may
   * not approve.
   */
  readonly listVersion: string;
  readonly detailsVersion: number;
  readonly consent: string | undefined;
  readonly mailbox: string | undefined;
  /** Whether one is connected, also one that still has to pass its test. Undefined for who may only look. */
  readonly hasMailbox?: boolean | undefined;
  readonly letters: readonly WaitingLetterAnswer[];
  /** False for a person who lives where letters cannot be written yet. */
  readonly hasLetters: boolean;
  /** What does not go today waits, and needs another approval. `mayGoToday` says how many that are. */
  readonly today: LeftToday & { readonly limit: number };
  readonly whyNotSend: WhyNotSend | undefined;
  /**
   * The last look for replies has not got to its end, so "Send" is refused with `look-failed` as long as a
   * reminder or a final notice is among the letters. The others can go once those are set aside.
   */
  readonly remindersWait: boolean;
  /**
   * The look that reminders wait for, when it has failed. Send it back with `lookedMyself`. Undefined while it
   * is still on: then say that the app is looking, and not that it did not work.
   */
  readonly failedLook: string | undefined;
  /** Letters that wait and cannot be read. While there are any, nothing goes. */
  readonly damaged: number;
}

export interface NamedLetter extends LetterName {
  readonly company: string;
  readonly kind: WaitingLetter['kind'];
}

/** One that still waits, so that it can be set aside from here. */
export interface RefusedLetter extends NamedLetter {
  readonly fingerprint: string;
}

/** One that somebody says went, and what exactly they said. */
export interface SaidToHaveGone extends NamedLetter {
  readonly said: Extract<Said, 'went' | 'count-as-sent' | 'close-anyway'>;
}

/** The last time that somebody pressed "Send". */
export type Sending =
  | { readonly state: 'none' }
  | {
      readonly state: 'waiting' | 'running';
      readonly id: string;
      /**
       * Those that have gone so far, as the removal tool has noted. One that is among them has gone, and one
       * that is not may have.
       */
      readonly went: readonly NamedLetter[];
      /** How many may go today. */
      readonly of: number;
      /**
       * So many more were approved, and wait for another day and another approval. Left out for none, and right
       * after the last one went, when only what came of them is stored.
       */
      readonly forAnotherDay?: number;
    }
  | SendingEnded;

/** One of which nobody knows whether it went, with what helps to find it in a mailbox. */
export interface OpenLetter extends NamedLetter {
  readonly said: 'nothing' | 'cannot-tell';
  /** Left out, like `subject`, when it cannot be read any more. */
  readonly to?: string;
  readonly subject?: string;
}

export interface SendingEnded {
  readonly state: 'ended';
  /** Names this send in `sayWhatWent`, `sayWhichWent` and `sayWhatCounts`. */
  readonly id: string;
  /** When the first letter could go, to find the letters in a mailbox. Left out when that cannot be read. */
  readonly beganAt?: IsoTime;
  /** Undefined when that cannot be read. */
  readonly at: IsoTime | undefined;
  /**
   * After a send that was cut off, also those that the removal tool has noted as gone, before an admin has
   * looked at the folder.
   */
  readonly went: readonly NamedLetter[];
  /**
   * Those of `went` of which only somebody said so. The mail server took all others of `went`. After
   * `count-as-sent` and `close-anyway`, nobody knows whether the company got it.
   */
  readonly saidToHaveGone?: readonly SaidToHaveGone[];
  /**
   * How many letters this send was about, without those that were set aside. When the lists here name fewer,
   * the others did not go with it and do not wait any more: they were sent by hand, set aside or taken out.
   */
  readonly of?: number;
  readonly notDelivered: readonly NamedLetter[];
  /** Those of `notDelivered` whose address may well be right. */
  readonly doubtful: readonly NamedLetter[];
  /** The mail server did not take them. They still wait. */
  readonly refused: readonly RefusedLetter[];
  /** Refused when the mail server was asked, before anything went. They still wait. */
  readonly refusedWhenAsked: readonly RefusedLetter[];
  readonly setAside: readonly NamedLetter[];
  /** Nothing happened to these, and they still wait. They need another press on "Send". */
  readonly stillWait: readonly NamedLetter[];
  /**
   * So many first letters of `stillWait` had no turn, although nothing stopped the send. Do not say that they did
   * not go, as if something had failed. Left out for none, and when something stopped the send.
   *
   * Nearly always the limit of that day held them back. That is not stored, and the limit can be another one
   * since. Upstream also keeps some back by its rules by region, without a word. So do not name a reason as if it
   * were known.
   */
  readonly hadNoTurn?: number;
  /**
   * Why not everything had its turn. Most of these are no failure, and then there is no code: say what has
   * changed. With `no-consent` and `consent-changed`, the letters wait for somebody's OK.
   */
  readonly stopped:
    | {
        readonly why: SendStop;
        readonly problemCode: ProblemCode | undefined;
        /** The letter that it was at. */
        readonly letter: NamedLetter | undefined;
      }
    | undefined;
  /**
   * Nobody knows whether these went. Until each has an answer, nothing is written or sent. With
   * `cannot-tell` it is still open: the person then has to choose what counts. They are in the order in which the
   * removal tool sends, so the first ones are the most likely to have gone.
   */
  readonly open: readonly OpenLetter[];
  /**
   * So many of those of `open` with `nothing` can have gone at the most (`mostThatWent`). It is never too small as
   * far as the app knows, but what is stored can be wrong. So take more than that from somebody who has looked,
   * and ask them once more. Left out when nobody can tell: say so then, and name no number.
   */
  readonly openAtMost?: number;
  /** The same for those of `open` with `cannot-tell`. */
  readonly unsureAtMost?: number;
  /**
   * The folder of the person cannot be read at the moment, and the work for them is on hold or about to be. Some of
   * `open` may have gone for certain, and only the folder says which. So do not call them unknown and do not ask
   * about them, because every answer about them is refused (`folder-unreadable`). Say so, and ask again soon.
   */
  readonly folderUnreadable?: true;
  /**
   * Somebody has said that these went, and the removal tool does not know it yet. Nothing is sent before it
   * does. Try it again with the same `said`.
   */
  readonly toTell: readonly (NamedLetter & Partial<Pick<SaidToHaveGone, 'said'>>)[];
  /**
   * No job is telling it any more, so it did not work. Offer to try it again, with the same answer as before,
   * or to close the question with `close-anyway`. The letter then comes up for review again.
   */
  readonly canCloseAnyway: boolean;
  readonly mayHaveGone: SendResult['mayHaveGone'];
}

/** What a press on "Send" gets. */
export type SendAnswer = Sending & {
  /** Letters were on their way already, so this press sent nothing. They can be others than those shown. */
  readonly startedBefore?: true;
};

export interface SentLetterAnswer extends LetterName, Pick<WaitingLetter, 'kind' | 'text'> {
  /** Undefined where the app was not there when it went. */
  readonly to: string | undefined;
  readonly subject: string | undefined;
  /**
   * After a crash nobody could tell whether it went, and it counts as sent. Say "Counted as sent. Nobody knows
   * whether it went.", and nowhere that it went or was sent.
   */
  readonly countedAsSent?: true;
}

export interface SentLine
  extends LetterName, Pick<SentLetterAnswer, 'to' | 'subject' | 'countedAsSent'> {
  readonly company: string;
  readonly at: IsoTime | undefined;
  /** Undefined for a form. */
  readonly kind: WaitingLetter['kind'] | undefined;
  /**
   * - `mail`: the app sent it, or tried to (`countedAsSent`).
   * - `not-by-the-app`: the person sent it, or it went before the app was there. Nobody knows which.
   * - `form`: the person submitted it. Never say that it was sent by email.
   */
  readonly how: 'mail' | 'not-by-the-app' | 'form';
  /** All of it. Undefined for a form whose text is not kept any more. */
  readonly text: string | undefined;
}

export interface SentLetters {
  /** The newest first, and those without a time last. */
  readonly sent: readonly SentLine[];
  /** Without the search. */
  readonly total: number;
  /** Letters that went and cannot be read. */
  readonly damaged: number;
}

const letterName = { ref: id, followUp: optional(id) };
const shownFields = { ...letterName, fingerprint: id };
const shown = object(shownFields);
/** `mayArriveTwice` only after a yes for this very letter, when the server has asked (`may-arrive-twice`). */
const toSend = object({ ...shownFields, mayArriveTwice: optional(yesOrNo) });
/** More than there are companies. */
const MOST_LETTERS = 2000;

export const letterRoutes = {
  letters: route<LettersToCheck>()({
    method: 'GET',
    url: '/api/people/:personId/letters',
    access: { person: 'view' },
  }),
  /**
   * Approves exactly these letters, once. `letters` and `setAside` together are every waiting letter but
   * those with `byHandOnly`, which the page shows apart. If anything is different by now, nothing goes. A
   * second press starts nothing, and gets the same answer.
   */
  sendLetters: route<SendAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/letters/send',
    access: { person: 'manage' },
    ownerOnly: true,
    takesLongLists: true,
    body: object({
      listVersion: id,
      /** `detailsVersion`. */
      basedOn: wholeNumber(0, 2_147_483_647),
      consent: id,
      mailbox: id,
      letters: list(toSend, MOST_LETTERS),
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
  /**
   * What became of letters that nobody knows about. `send-again` and `count-as-sent` are for those that are
   * `cannot-tell`, and `close-anyway` for those in `toTell`, while `canCloseAnyway` is true.
   */
  sayWhatWent: route<Sending>()({
    method: 'POST',
    url: '/api/people/:personId/letters/open',
    access: { person: 'manage' },
    ownerOnly: true,
    takesLongLists: true,
    body: object({
      sendId: id,
      letters: list(object(letterName), MOST_LETTERS),
      said: oneOf(...ANSWERS),
    }),
  }),
  /**
   * The same for a whole list of those with `nothing`, each of them in one of the three. All of it is saved in one
   * step, or none: somebody can have said something about one of them since (`letters-changed`). One that is in
   * none of them stays open.
   */
  sayWhichWent: route<Sending>()({
    method: 'POST',
    url: '/api/people/:personId/letters/open/list',
    access: { person: 'manage' },
    ownerOnly: true,
    takesLongLists: true,
    body: object({
      sendId: id,
      went: list(object(letterName), MOST_LETTERS),
      didNotGo: list(object(letterName), MOST_LETTERS),
      cannotTell: list(object(letterName), MOST_LETTERS),
    }),
  }),
  /**
   * What counts for those with `cannot-tell`, each of them in one of the two. Those in `sendAgain` wait with the
   * others, go only with another approval, and may arrive twice. The companies in `countAsSent` may never have got
   * one. So say both before you send this. All of it is saved in one step, or none (`letters-changed`). One that is in
   * none of them stays as it is, and nothing goes before it has an answer.
   */
  sayWhatCounts: route<Sending>()({
    method: 'POST',
    url: '/api/people/:personId/letters/open/unsure',
    access: { person: 'manage' },
    ownerOnly: true,
    takesLongLists: true,
    body: object({
      sendId: id,
      sendAgain: list(object(letterName), MOST_LETTERS),
      countAsSent: list(object(letterName), MOST_LETTERS),
    }),
  }),
  /**
   * Leaves these companies out from now on. Used for all that the mail server refused, in one step. Those that
   * say something else by the time that it is done stay, and `needs` of the run names them.
   */
  setAsideLetters: route<RunAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/letters/set-aside',
    access: { person: 'manage' },
    ownerOnly: true,
    takesLongLists: true,
    body: object({ letters: list(shown, MOST_LETTERS) }),
  }),
  /** The person sent it from their own mailbox. */
  markLetterSent: route<RunAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/letters/sent',
    access: { person: 'manage' },
    body: shown,
  }),
  /**
   * After `not-chosen` or `folder-behind`: hands over the details if the removal tool has others, and takes out
   * what waits for companies that are not chosen any more. It writes no new first letter and sends nothing.
   * Show the letters again when it is done.
   */
  takeOutNotChosen: route<RunAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/letters/not-chosen',
    access: { person: 'manage' },
  }),
  /** Everything that went. */
  sentLetters: route<SentLetters>()({
    method: 'GET',
    url: '/api/people/:personId/letters/sent',
    access: { person: 'view' },
    query: object({ search: optional(text(200, 0)) }),
  }),
} as const;
