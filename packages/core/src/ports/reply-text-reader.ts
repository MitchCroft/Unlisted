import type { RequestRef } from '../ids.js';
import type { StopSignal } from '../jobs/job-handler.js';
import type { ReplyContent } from '../replies/reply.js';
import type { MailboxLogin, MailProblem, UpstreamRecord } from './upstream.js';

/**
 * Gets the text of replies out of a person's mailbox, after upstream has read them. Upstream keeps only the
 * id of each mail. This looks those mails up again and only looks: nothing is marked as read, moved or
 * deleted there. It is for people who want the app to read the text, and for nobody else (#459).
 *
 * The ids of upstream's record are also those of mail about something else, such as a receipt from a
 * company where the person is a customer. Nothing in such a mail is ever given.
 *
 * Both methods throw an `UpstreamError` when no server was asked: the settings cannot be used (`refused`),
 * the job was told to stop (`not-finished`), or it cannot run on this machine (`no-sandbox`, `disk`). A server
 * that the app may not use is not asked either, and `stopped` says so (`server-not-usable`).
 */
export interface ReplyTextReader {
  /** Signs in once, looks for these mails and leaves. */
  read(mailbox: MailboxLogin, question: ReplyQuestion, stop: StopSignal): Promise<FoundTexts>;
  /** Signs in once, opens the folders and leaves. For the test of a mailbox. It gets no mail. */
  signIn(mailbox: MailboxLogin, stop: StopSignal): Promise<MailboxLook>;
}

export interface ReplyQuestion {
  /** As in `UpstreamRecord.mailRead`. Strangers chose them, and they can be of any form and length. */
  readonly mailIds: readonly string[];
  /** The requests that a mail can name. `lettersThatWent` gives them. */
  readonly letters: readonly LetterThatWent[];
}

export interface LetterThatWent {
  readonly ref: RequestRef;
  readonly sentAt: Date;
  /** The id of each letter of the request that is known. An answer names one of them. */
  readonly mailIds: readonly string[];
}

/** The requests that upstream looks for answers to: those that something went for, and that do not wait. */
export const lettersThatWent = ({
  requests,
}: Pick<UpstreamRecord, 'requests'>): readonly LetterThatWent[] =>
  requests.flatMap(({ ref, state, sentAt, letterIds = [] }) =>
    sentAt === undefined || state === 'draft' ? [] : [{ ref, sentAt, mailIds: letterIds }],
  );

/** What came of looking into the mailbox. */
export interface MailboxLook {
  /** Folders that the settings name, and that are not there or cannot be opened. */
  readonly foldersNotFound: readonly string[];
  /** Why it did not get to the end. Left out when it did. */
  readonly stopped?: {
    readonly problem: MailProblem;
    /** In the app's words, never in those of the mail server. */
    readonly reason: string;
    /** The number of a system error, or the name of an error. */
    readonly code?: number | string;
    /**
     * The mails that it was looking for when the connection ended, so that one of them may have ended it.
     * Mostly one. Left out when it was at no mail, or when that is not known.
     */
    readonly at?: readonly string[];
  };
}

export interface FoundTexts extends MailboxLook {
  /**
   * What was found for each id, in the order of the question. Each id is there at least once, and more
   * than once when different mails with this id name a request.
   */
  readonly mails: readonly FoundMail[];
}

export type FoundMail = {
  readonly mailId: string;
  /**
   * How many different mails with this id are in the mailbox, as far as could be seen. The sender chooses
   * the id. With more than one, there may be another mail for the person to look at.
   */
  readonly withThisId: number;
} & (
  | ({ readonly outcome: 'read' } & TextOfMail)
  /**
   * Nothing but the text that a person can see names the request, and no other one is named anywhere in the mail
   * (#474). The rest of it can be about anything, so it is never for helpers. A report that a letter did not
   * arrive is not one of these.
   */
  | ({ readonly outcome: 'named-in-text' } & TextOfMail)
  | {
      readonly outcome: 'not-read';
      readonly because: NotReadBecause;
      /** The request that the mail is about, if that is known. */
      readonly ref?: RequestRef;
    }
);

export interface TextOfMail {
  /** The request that the mail names. That is no proof of who wrote it. */
  readonly ref: RequestRef;
  /** When the mail server got it. */
  readonly receivedAt: Date | undefined;
  /**
   * Where it is: which folder, and its number there. Upstream reads the folders and the mails in this
   * order. Left out when that is not known.
   */
  readonly place?: readonly [folder: number, number: number];
  /** The address in the line of the sender, in small letters. Anybody can write anything there. */
  readonly senderAddress: string;
  readonly content: ReplyContent;
}

export type NotReadBecause =
  /**
   * It names no request, so it is about something else, and no business of the app. Rarely it is a reply
   * that names only the company's own number: upstream knows which request that is, and the app does not.
   */
  | 'names-no-request'
  /**
   * It names a request in neither its subject nor by the letter that it answers, and does not fit what
   * `named-in-text` asks for: it is a report that a letter did not arrive, it names another request as well,
   * or nobody can see the name.
   */
  | 'only-in-text'
  /** It is in none of the folders. Somebody can have moved or deleted it. */
  | 'not-found'
  /** Its id is of a form that no mail server is asked for: too long, or with hidden or special letters. */
  | 'odd-id'
  /** Its first 2 MB have no text. */
  | 'too-large'
  /** It cannot be taken apart, or not in the time for one mail. */
  | 'unreadable'
  /** The mail server did not search for it, or did not give it. */
  | 'refused'
  /**
   * Its turn did not come, and `stopped` says why. Without that, there was too much to look through. Asking
   * again helps when many were asked for at once, and not always for a mail without an id of its own.
   */
  | 'not-reached';
