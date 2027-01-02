import type { AddsCompanies } from '../people/index.js';
import { PROBLEM_CODES, type ProblemCode } from '../problems/problems.js';
import type { ConnectingRefusal, FirstPasswordRefusal } from './connecting.js';
import type { NamedLetter } from './letters.js';
import type { LinkRefusalAnswer } from './links.js';
import type { FieldProblem } from './shape.js';
import type { PageRefusal, SignInRefusal } from './signing-in.js';

/** Nothing more to know than the reason. */
type NoDetails = Readonly<Record<string, never>>;

type SignInRefusals = {
  readonly [
    R in
      | SignInRefusal
      | ConnectingRefusal
      | FirstPasswordRefusal
      | LinkRefusalAnswer
      | PageRefusal as R['reason']
  ]: R['details'];
};

/**
 * Why the server refused something that was asked in the right form, and what a screen has to know to go
 * on. A reason is never about how the app is run, and none tells a stranger that a person exists.
 */
export interface Refusals extends SignInRefusals {
  /** Somebody else changed it since it was on the screen. Load it again. */
  'changed-since': NoDetails;
  'only-the-owner': NoDetails;
  /** What is stored cannot be read. Entering it again repairs it. */
  unreadable: NoDetails;
  /** This account has the person already. */
  'already-added': { readonly id: string };
  /** Ask whether the place is right, then send the same again with `placeConfirmed`. */
  'confirm-place': { readonly unclear: 'country' | 'region' };
  /** Ask, with the number, then send the same again with these as `moreCompanies`. */
  'confirm-more-companies': {
    readonly settings: readonly AddsCompanies[];
    readonly companies: number;
    readonly basedOn: number;
  };
  /** The text that was agreed to is not the newest one. Show that one, and ask again. */
  'wording-changed': NoDetails;
  /** Ask, with the number, then send the same again with it as `deletes`. */
  'confirm-delete-replies': { readonly texts: number };
  /** The app does not work with this email address, for the reason that its preset has. */
  'mail-provider-unsupported': NoDetails;
  /** An account has as many channels outside the app as it can have. One has to go first. */
  'too-many-channels': { readonly most: number };
  /** Not found, or not allowed. Which of them is not said, because that would tell what is in a network. */
  'mail-server-unusable': { readonly server: 'sending' | 'reading' };
  /** A good test of the mailbox, or the choice to send by hand, is missing. */
  'set-up-not-finished': NoDetails;
  'no-consent': NoDetails;
  /** Sending is on. Ask for `sending` until it has ended. */
  'letters-on-their-way': NoDetails;
  /** Somebody has to say first what became of letters. `sending` names them. */
  'open-question': NoDetails;
  /**
   * The removal tool is still being told of letters that went, or that somebody set aside or sent by hand. Ask
   * again when no `act` job is open any more, and load the letters again.
   */
  'still-telling': NoDetails;
  /** What waits is not what was on the screen. Nothing went: load it again. */
  'letters-changed': NoDetails;
  /** Every letter was set aside, so there is nothing to approve. */
  'nothing-to-send': NoDetails;
  /** It did not pass its test as it is saved now, or needs another password. Lead to the mailbox. */
  'mailbox-not-ready': NoDetails;
  /**
   * A reminder or a final notice is among the letters, and the last look for replies failed or is still on, so
   * a company may have answered. `LettersToCheck.failedLook` tells which. Offer a new look, to set those letters aside, and "I looked myself, there is no answer"
   * (`lookedMyself`). The removal tool sends everything that waits, so the other letters wait too.
   */
  'look-failed': NoDetails;
  /**
   * "I looked myself" was about a look that is not the last one any more, or that is still on, so it does not
   * count. Load the letters again.
   */
  'another-look': NoDetails;
  /**
   * Somebody has said that these went, also by hand, and the removal tool still has them waiting. Ask about
   * each of them,
   * by its name. Then send the same again with `mayArriveTwice` beside those with a yes, and set the others
   * aside. Do not remember a yes: it is for these letters and this press.
   */
  'may-arrive-twice': { readonly letters: readonly NamedLetter[] };
  /**
   * Nothing was noted: the text names only these requests, which are to other companies than the one that it
   * was pasted beside.
   */
  'which-request': { readonly refs: readonly string[] };
  /** Nothing was noted: the letter or the form of this request still waits here. See `addReply`. */
  'still-waits': NoDetails;
  /** Nothing was noted: these words were added to this request before, or are its text from the mailbox. */
  'same-answer': NoDetails;
  /** This reply has its text from the mailbox, and nobody writes over that. */
  'has-text': NoDetails;
  /** Somebody pasted other words beside this reply since. Show those first. See `pasteReplyText`. */
  'text-changed': NoDetails;
  /** The person wants no text of replies to be kept, so there is nothing to paste beside one. */
  'texts-off': NoDetails;
  /** A job of this person is still running, or was cut off some minutes ago. Try again soon. */
  'work-not-over': NoDetails;
  /** Not so many mailboxes use this server as the page said. Ask again, with this number. */
  'confirm-take-back': { readonly mailboxes: number };
  /** Nobody else who can sign in is an admin, so this one stays one and active. Load the accounts again. */
  'last-admin': NoDetails;
  /** A group of the sign-in service says whether this one is an admin. It is changed there. */
  'service-decides': NoDetails;
  /**
   * The folder of this person cannot be read. For an admin who wants to use what is there: a copy has to be put
   * back. For an answer about letters: nothing was noted. Ask for `sending` until it has no `folderUnreadable`.
   */
  'folder-unreadable': NoDetails;
}
export type Reason = keyof Refusals;

/** Fails to compile when a reason is not here. */
const REASONS: Readonly<Record<Reason, true>> = {
  'wrong-login': true,
  wait: true,
  'passwords-off': true,
  'no-password': true,
  'wrong-code': true,
  'will-be-second-account': true,
  'nothing-to-set-up': true,
  'no-service': true,
  'service-not-ready': true,
  'wrong-password': true,
  'nothing-to-connect': true,
  'person-has-account': true,
  'account-has-service': true,
  'not-let-in': true,
  'loses-admin-right': true,
  'no-other-way': true,
  'has-password': true,
  'not-connected': true,
  'sign-in-again': true,
  'address-taken': true,
  'link-over': true,
  'address-has-account': true,
  'account-not-active': true,
  'own-account': true,
  'page-out-of-date': true,
  'too-many-channels': true,
  'changed-since': true,
  'only-the-owner': true,
  unreadable: true,
  'already-added': true,
  'confirm-place': true,
  'confirm-more-companies': true,
  'wording-changed': true,
  'confirm-delete-replies': true,
  'mail-provider-unsupported': true,
  'mail-server-unusable': true,
  'set-up-not-finished': true,
  'no-consent': true,
  'letters-on-their-way': true,
  'letters-changed': true,
  'open-question': true,
  'still-telling': true,
  'nothing-to-send': true,
  'mailbox-not-ready': true,
  'look-failed': true,
  'another-look': true,
  'may-arrive-twice': true,
  'which-request': true,
  'still-waits': true,
  'same-answer': true,
  'has-text': true,
  'text-changed': true,
  'texts-off': true,
  'work-not-over': true,
  'confirm-take-back': true,
  'last-admin': true,
  'service-decides': true,
  'folder-unreadable': true,
};

export type Refusal = {
  readonly [R in Reason]: { readonly reason: R; readonly details: Refusals[R] };
}[Reason];

/** Every answer that is not a yes. The first three are what the server's own errors have as well. */
export type ErrorAnswer = {
  readonly statusCode: number;
  /** The usual name of the status. */
  readonly error: string;
  /** A sentence for the person. It never repeats what was sent. */
  readonly message: string;
  /** To look up. Always there when something went wrong in the app, from 500 on. */
  readonly problemCode?: ProblemCode;
  /** What is wrong with what was typed, field by field, by the names that were sent. */
  readonly problems?: readonly FieldProblem[];
} & (Refusal | { readonly reason?: undefined });

/**
 * What an answer says about why it is no yes. It can come from something in between, such as a proxy with
 * a page of its own, so nothing is taken from it that is not known. Undefined when it is not from the app.
 */
export function readError(body: unknown): ErrorAnswer | undefined {
  if (!isObject(body)) return undefined;
  const { statusCode, error, message, problemCode, problems, reason, details } = body;
  if (typeof statusCode !== 'number' || typeof error !== 'string' || typeof message !== 'string') {
    return undefined;
  }
  return {
    statusCode,
    error,
    message,
    ...(isKeyOf(PROBLEM_CODES, problemCode) ? { problemCode } : {}),
    ...(Array.isArray(problems) ? { problems: problems.filter(isFieldProblem) } : {}),
    ...(isKeyOf(REASONS, reason) && isObject(details) ? ({ reason, details } as Refusal) : {}),
  };
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isKeyOf = <T extends object>(names: T, value: unknown): value is keyof T =>
  typeof value === 'string' && Object.hasOwn(names, value);

const isFieldProblem = (value: unknown): value is FieldProblem =>
  isObject(value) && typeof value['field'] === 'string' && typeof value['message'] === 'string';
