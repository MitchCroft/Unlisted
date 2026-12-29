import type { Secret } from '../credentials/secret.js';
import type { PersonId, RequestRef } from '../ids.js';
import type { MailSettings } from '../mail/mail-settings.js';

/**
 * The only boundary that knows about the upstream tool (fuck-data-brokers). The real implementation
 * lives in packages/upstream-adapter and runs upstream as one subprocess per job, with a scrubbed
 * environment and the person's own folder as FDB_HOME. Nothing outside the adapter may mention
 * upstream's commands, environment variables or state.json shape.
 *
 * Every method first asks `PersonFolders` for the person's folder, and passes on its
 * `PersonFolderError`. So a folder that is gone never looks like "nothing was sent yet".
 * A method that does not finish its work throws an `UpstreamError`. Sending and reading mail can stop
 * halfway, so there the reason is part of the result.
 *
 * The caller holds the person's lock. Only `readRecord` can also be used while a job is running.
 */
export interface UpstreamGateway {
  /**
   * Creates or replaces the person's details. Rewrites every first letter and form text that has not
   * gone, and drops those for brokers that do not cover the new place. Letters that went and
   * follow-ups that wait stay as they are.
   */
  setProfile(personId: PersonId, profile: PersonProfile): Promise<void>;
  /** Refreshes the broker list and writes the next letters, forms and reminders. Never sends. */
  prepare(personId: PersonId, options: PrepareOptions): Promise<PrepareResult>;
  /**
   * Throws a waiting letter away. For a first letter this also leaves the broker out from now on. For
   * a follow-up the request stays as it is.
   */
  setAside(personId: PersonId, letter: LetterId): Promise<void>;
  /** The person sent this letter by hand, or submitted the form of this request. */
  markSent(personId: PersonId, letter: LetterId): Promise<void>;
  /** The forms that wait for the person, with the page of each. Writes no new ones. */
  listForms(personId: PersonId): Promise<readonly WaitingForm[]>;
  /** What went wrong with a broker's form. This can write a follow-up. */
  reportForm(personId: PersonId, ref: RequestRef, problem: FormProblem): Promise<void>;
  /** Reads a reply that the person pasted, and writes an answer if one is needed. */
  addReply(personId: PersonId, reply: PastedReply): Promise<AddReplyResult>;
  /**
   * Sends what waits. Upstream sends its whole queue; there is no per-request send. Throws only when
   * nothing was sent.
   */
  sendQueued(personId: PersonId, mailbox: MailboxLogin, options: SendOptions): Promise<SendResult>;
  /** Reads the mailbox, classifies replies, writes answers and notices. */
  readReplies(personId: PersonId, mailbox: MailboxLogin): Promise<ReadRepliesResult>;
  /** Everything upstream has recorded about the person. Reads a file, and runs nothing. */
  readRecord(personId: PersonId): Promise<UpstreamRecord>;
}

export interface PersonProfile {
  readonly name: string;
  /** Letters go from this address, and answers come back to it. */
  readonly email: string;
  /** Other addresses that brokers may know the person by. None of them is `email`. */
  readonly otherEmails?: readonly string[];
  /**
   * `email` is used for these requests only. Letters then ask brokers to search by `otherEmails`, of
   * which there must be at least one, and not to add `email` to their records.
   */
  readonly replyOnly?: boolean;
  readonly city?: string;
  readonly region?: string;
  readonly country?: string;
  /** Upstream jurisdiction key, taken from upstream's own list. */
  readonly place: string;
}

export interface PrepareOptions {
  /** `people-search` is the small set to start with: sites that show people's details to anyone. */
  readonly brokers: 'people-search' | 'all';
  /** At most this many new first letters. */
  readonly letters?: number;
  /** At most this many new forms. */
  readonly forms?: number;
}

/** How many of each were written. */
export interface PrepareResult {
  readonly letters: number;
  readonly forms: number;
  readonly reminders: number;
}

/** Names one letter of a person. No two that wait have the same one. */
export interface LetterId {
  readonly ref: RequestRef;
  /** Upstream's name for a follow-up. Left out, this is the first letter or the form. */
  readonly followUp?: string;
}

/** A letter that is written and has not gone. */
export interface WaitingLetter extends LetterId {
  /** `other` is a follow-up of a kind that the app does not know. It is sent like the others. */
  readonly kind: 'first-letter' | 'answer' | 'reminder' | 'final-notice' | 'other';
  readonly brokerName: string;
  /** The address that the broker list has now: upstream looks it up when it sends. */
  readonly to: string;
  readonly subject: string;
  /** All of it, exactly as it will be sent. */
  readonly text: string;
  /** `sendQueued` leaves it out, because upstream wants the person to look at the address first. */
  readonly byHandOnly: boolean;
}

/** One read of a person's record. Its parts always belong together. */
export interface UpstreamRecord {
  /**
   * Is another one after every change, and holds no personal data. Undefined when upstream has saved
   * nothing for this person yet. For somebody who had a record before, that means it was lost.
   */
  readonly fingerprint: string | undefined;
  readonly requests: readonly UpstreamRequest[];
  /**
   * Every letter that a send could send, in the order they go. A few may stay behind: upstream also
   * has rules by region that the record does not show.
   */
  readonly waiting: readonly WaitingLetter[];
  /** The `Message-ID` of each mail that upstream has read, or `sha256:` and a hash if it had none. */
  readonly mailRead: readonly string[];
}

/** A request as read from upstream; `state` is upstream's own state name, not yet mapped. */
export interface UpstreamRequest {
  readonly ref: RequestRef;
  /** Upstream's key for the broker. It stays the same when the broker's name changes. */
  readonly brokerKey: string;
  readonly brokerName: string;
  readonly state: string;
  readonly via: 'email' | 'form' | 'unknown';
  /** Upstream's key for the law that the letter cites. */
  readonly law?: string;
  /** When the letter went or the form was submitted. A letter that goes again keeps it. */
  readonly sentAt?: Date;
  readonly dueAt?: Date;
  /** When a reminder was written. It may still be waiting. */
  readonly remindedAt?: Date;
  readonly noticeDueAt?: Date;
  /** The letter that went, while upstream has it. It does not record the address it went to. */
  readonly sentLetter?: SentLetter;
  /** What goes into the broker's form, or went into it. */
  readonly formText?: string;
  /** Upstream's dated history lines, oldest first, exactly as written. */
  readonly log: readonly string[];
  readonly theirRef?: string;
  readonly bouncedTo?: string;
  /** The mail server refused a letter of this request. It goes last the next time. */
  readonly sendRefused: boolean;
}

export interface SentLetter {
  /** Left out when upstream only has the subject of a later letter. */
  readonly subject?: string;
  readonly text: string;
}

/** A broker's form that waits for the person to fill it in. */
export interface WaitingForm {
  readonly ref: RequestRef;
  readonly brokerName: string;
  /** Its address, from the broker list or from the broker's own reply. */
  readonly page: string;
  /** What to fill in, by upstream's name for the field. Empty if the person has to decide first. */
  readonly enter: Readonly<Record<string, string>>;
  /** Upstream's words about what the form asks for, when it has looked. */
  readonly asksFor?: string;
  readonly instructions?: string;
}

export type FormProblem =
  /** It does not go through without an identity document. */
  | 'demands-id'
  /** It, or the link in their mail, does not work. */
  | 'broken'
  /** It asks for more personal details than the person wants to give. */
  | 'asks-for-more'
  /** An earlier problem is over: the person wants to try the form again. */
  | 'try-again';

export interface PastedReply {
  readonly text: string;
  /** Left out, upstream looks for it in the text. */
  readonly ref?: RequestRef;
}

export type AddReplyResult =
  | { readonly recorded: true; readonly reply: BrokerReply }
  /** Nothing was recorded: the person has to say which request it answers. */
  | { readonly recorded: false; readonly mayAnswer: readonly RequestRef[] };

/** A reply that upstream read. What it changed is in the record. */
export interface BrokerReply {
  readonly ref: RequestRef;
  /** Upstream's own name for what it means, not yet mapped. */
  readonly kind: string;
  /** An answer that waits nowhere, because upstream has no address for it. It is given only here. */
  readonly unsendableAnswer?: { readonly subject: string; readonly text: string };
}

/** What it takes to log in to the person's mailbox. It is never logged, and never part of an error. */
export interface MailboxLogin {
  readonly settings: MailSettings;
  readonly password: Secret;
}

export interface SendOptions {
  /**
   * What the person agreed to: `waiting`, as they were shown it. If anything else waits by now, or
   * one of these changed, nothing is sent.
   */
  readonly approved: readonly WaitingLetter[];
  /**
   * Whether the person agreed that first letters may go to companies that do not have them yet.
   * Without it, first letters stay and follow-ups go.
   */
  readonly acceptFirstLetterWarning: boolean;
  /** At most this many first letters. Follow-ups always go. */
  readonly limit?: number;
}

export interface SendResult {
  /** In the order they went. */
  readonly sent: readonly LetterId[];
  /** The mail server said that these addresses do not exist. */
  readonly bounced: readonly LetterId[];
  /** The mail server did not take these. They still wait. */
  readonly refused: readonly LetterId[];
  /** First letters that wait for the person to accept the warning. */
  readonly heldForConsent: number;
  /** Why it stopped early. Left out when everything was tried. */
  readonly stopped?: MailProblem;
  /**
   * After a send that failed or was cut off: the mail server may have taken one letter that still
   * waits. Tell the person before they send again, because its broker can then get it twice.
   */
  readonly oneLetterMayHaveGone: boolean;
}

export interface ReadRepliesResult {
  readonly replies: readonly BrokerReply[];
  /** Mail that changed nothing. The person has to look at it in their mailbox. */
  readonly unconfirmed: readonly UnconfirmedMail[];
  /** Mailboxes in the settings that do not exist. The others were read. */
  readonly foldersNotFound: readonly string[];
  /** Why it stopped early. What it read before is in `replies` all the same. */
  readonly stopped?: MailProblem;
}

export interface UnconfirmedMail {
  readonly ref?: RequestRef;
  readonly subject?: string;
}

/** Why sending or reading mail stopped early. */
export type MailProblem =
  | 'wrong-password'
  | 'server-unreachable'
  | 'bad-certificate'
  /** The person's mail provider takes no more letters for now. */
  | 'sending-limit'
  /** Another run holds the person's folder. Nothing was tried. */
  | 'busy'
  /**
   * There is no room to record what goes, for example because the disk is full. Nothing was tried:
   * upstream would send the same letter again with every further send.
   */
  | 'disk-full'
  /** What waits is not what the person agreed to. Nothing was tried. */
  | 'letters-changed'
  /** Any other reason, or it was cut off. */
  | 'interrupted';

export type UpstreamProblem =
  /** Upstream does not accept what it was given. Nothing changed. */
  | 'refused'
  /** Another run holds the person's folder. Nothing changed. */
  | 'busy'
  /**
   * The person's record is there, and cannot be read: it is damaged, too large, or not an ordinary
   * file. No job can run until somebody puts it right. It never means that nothing was sent.
   */
  | 'unreadable-record'
  /**
   * The system did not read or save something, for example because the disk is full. Part of the work
   * may be saved.
   */
  | 'disk'
  /** Upstream did not start, failed, or was cut off. Its work may be saved all the same. */
  | 'not-finished';

/**
 * Why upstream did not do what it was asked. The message is for the operator. It holds nothing from
 * the person's record, no path and none of upstream's own words, which can repeat personal details.
 * There is no `cause`, for the same reason.
 */
export class UpstreamError extends Error {
  constructor(
    readonly problem: UpstreamProblem,
    message: string,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
}
