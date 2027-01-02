import type { Secret } from '../credentials/secret.js';
import type { PersonId, RequestRef } from '../ids.js';
import type { JobHold, StopSignal } from '../jobs/job-handler.js';
import type { MailSettings } from '../mail/mail-settings.js';
import { ProblemError, type ProblemCode } from '../problems/problems.js';
import type { KeptBack } from '../requests/kept-back.js';
import type { AnswerProgress, ReminderProgress } from '../status/status-mapping.js';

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
 * The caller holds the person's lock. Only `readRecord` can also be used while a job is running. During
 * a send, a letter may then be gone already and still be read as waiting.
 *
 * Every method but `readRecord` starts upstream, so it has to be given the signal that tells it to
 * stop. It settles only when upstream's process has really ended, also after `stop`, and starts none
 * when it was told before. It is then `not-finished`, or `interrupted` for sending and reading mail.
 * What was done until then may be saved.
 *
 * Sending and reading mail call upstream more than once, so they get the whole `JobHold` and ask it to
 * confirm before each call. For the other methods, their caller does that.
 */
export interface UpstreamGateway {
  /**
   * Creates or replaces the person's details. Rewrites the letter or form text of each request of
   * which nothing has gone yet, and drops it when the broker does not cover the new place. Once
   * something of a request went, all that waits for it keeps the old details: its follow-ups, the text
   * for a form that the broker asked for, and its letter when that goes again. Some places also make
   * upstream set follow-ups aside.
   */
  setProfile(personId: PersonId, profile: PersonProfile, stop: StopSignal): Promise<void>;
  /**
   * Refreshes the broker list, takes out what waits for companies that are not chosen any more, and
   * writes the next letters, forms and reminders. Never sends. When it fails, what it did until then
   * stays, and the next time goes on from there.
   *
   * Taken out are first letters and forms of which nothing went. A company that got one keeps its request,
   * with every answer and reminder. One whose letter was taken out gets a new one once it is chosen again,
   * with one exception: when the person left out another company with this one's name in its own, both
   * stay left out, because upstream could only take back both.
   *
   * **Ask the person first about each letter that may have gone,** and name those that nobody has an
   * answer for in `mayHaveGone`. The record says that they never went, so without that they would be
   * taken out, and the company could get a second one later.
   *
   * Upstream does not say how many letters come, so nobody can. `onWritten` is told how many there are, after
   * each part that is written.
   */
  prepare(
    personId: PersonId,
    what: PrepareOptions,
    stop: StopSignal,
    onWritten?: LettersWritten,
  ): Promise<PrepareResult>;
  /**
   * Writes the reminders that are due, and nothing else: it asks no registry for a newer list of companies, as
   * long as the one that is there fits this version, and writes to nobody new. Those that are kept back are set
   * aside as with `prepare`. When only such ones are due, upstream is not asked to write any.
   */
  writeReminders(
    personId: PersonId,
    what: RemindersToWrite,
    stop: StopSignal,
  ): Promise<WrittenReminders>;
  /**
   * Throws a waiting letter away. For a first letter this also leaves the broker out from now on. For
   * an answer the request stays, and no new one comes before the broker writes again. A reminder is
   * written again by the next `prepare`, unless that is told to keep it back (`PrepareOptions.keptBack`).
   *
   * `refused` if it does not wait, or not as it was `shown`. Also for what upstream has no way to set
   * aside: a letter that goes again (its request has a `sentAt`), a form that the broker asked for or
   * that a reminder became, and a first letter while something of another request waits for the same
   * broker, which would go with it.
   */
  setAside(personId: PersonId, shown: ShownLetter, stop: StopSignal): Promise<void>;
  /**
   * The person sent this letter by hand, or submitted the form of this request. `refused` if it does
   * not wait, or not as it was `shown`, so doing it twice changes nothing.
   */
  markSent(personId: PersonId, shown: ShownLetter, stop: StopSignal): Promise<void>;
  /** The forms that wait for the person, with the page of each. Writes no new ones. */
  listForms(personId: PersonId, stop: StopSignal): Promise<readonly WaitingForm[]>;
  /**
   * What went wrong with a broker's form. This can write a follow-up, or a letter in its place.
   * `refused` if upstream's new broker list changed what waits for the request in the same moment.
   */
  reportForm(
    personId: PersonId,
    ref: RequestRef,
    problem: FormProblem,
    stop: StopSignal,
  ): Promise<void>;
  /** Reads a reply that the person pasted, and writes an answer if one is needed. */
  addReply(personId: PersonId, reply: PastedReply, stop: StopSignal): Promise<AddReplyResult>;
  /**
   * Sends what waits. Upstream sends its whole queue; there is no per-request send. It goes in batches,
   * and before each one this looks again whether what waits is what the person agreed to, and whether
   * there is room to record what goes. It stops at the first failure and tries nothing again: only a
   * person decides about that.
   *
   * It sends nothing without a consent that counts, whoever calls it. A batch ends in the pause between two
   * letters when that consent ends, or after the mail server refused two addresses in a row.
   *
   * Before the first letter it asks the mail server whether it takes this person, and sends nothing
   * after a "no", or when it cannot tell. `sendAllTheSame` leaves the question out.
   *
   * Nothing goes either while a first letter waits for a company that is not `chosen`.
   *
   * Throws only when no letter was tried. After that, whatever goes wrong is part of the result, also
   * when the person's folder or record is gone since.
   */
  sendQueued(
    personId: PersonId,
    mailbox: MailboxLogin,
    what: SendOptions,
    hold: JobHold,
  ): Promise<SendResult>;
  /**
   * Reads the mailbox, classifies replies, writes answers and notices. Sends nothing. Throws only when
   * the mailbox was not opened.
   *
   * Whoever calls this never repeats it by itself after it stopped. Until a check got to the end again,
   * they also let no reminder and no final notice be written or sent: the company may have answered.
   */
  readReplies(personId: PersonId, mailbox: MailboxLogin, hold: JobHold): Promise<ReadRepliesResult>;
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

/**
 * Which companies get a first letter. Take it from the person at the moment when a job runs, with
 * `chosenCompanies`, and never from the job: somebody may have gone back to fewer while it waited.
 */
export interface ChosenCompanies {
  /** `people-search` is the small set to start with: sites that show people's details to anyone. */
  readonly brokers: 'people-search' | 'all';
  /**
   * Whether those are written to as well that sell the contact details of people at work. With
   * `people-search`, this adds nobody.
   */
  readonly workContacts: boolean;
}

export interface PrepareOptions extends ChosenCompanies {
  /**
   * The requests whose letter may have gone in an earlier send, and of which the person has not said yet
   * what happened. That is `stoppedAt` of a send with `mayHaveGone: 'one'`. With `'any'`, or without a
   * `stoppedAt`, nobody knows which one, so it is each approved letter that still waits. Keep them until
   * the person said so: after "it went", call `markSent`, and after "it did not go", leave it out here. A
   * request that no longer waits does no harm. Empty when there are none.
   *
   * They are never taken out. While one is for a company that is not chosen, nothing is sent
   * (`not-chosen`). If that company sells work contact details and all other brokers are chosen, no first
   * letter or form is written either, because upstream would write to other sellers too.
   */
  readonly mayHaveGone: readonly RequestRef[];
  /** At most this many new first letters. */
  readonly letters?: number;
  /** At most this many new forms. */
  readonly forms?: number;
  /** Write none for now. Those that wait already stay. See `RemindersWait`. */
  readonly withoutReminders?: boolean;
  /**
   * The reminders that must not go. Upstream writes them all the same, so each of them is set aside before
   * this ends, also one that waits from a job that was cut off. None of them is counted.
   */
  readonly keptBack?: KeptBack;
}

export interface RemindersToWrite {
  /** As in `PrepareOptions`. */
  readonly keptBack: KeptBack;
  /** Only to see whether any is due that is not kept back. Upstream goes by its own clock. */
  readonly now: Date;
}

export interface WrittenReminders {
  /** Without those that were set aside. */
  readonly reminders: number;
}

/** Is told how many new first letters one `prepare` has written so far. Forms and reminders are not among them. */
export type LettersWritten = (letters: number) => void;

export interface PrepareResult {
  /** How many of each were written. */
  readonly letters: number;
  readonly forms: number;
  readonly reminders: number;
  /** How many first letters and forms were taken out, because their company is not chosen any more. */
  readonly takenOut: number;
  /**
   * Those of `mayHaveGone` that still wait although their company is not chosen any more. The person has
   * to say what happened to them before anything can be sent.
   */
  readonly notTakenOut: readonly RequestRef[];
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

/** A form that waits for the person, with the text for it: `formText` of its request. */
export interface ShownForm {
  readonly ref: RequestRef;
  readonly formText: string;
}

/**
 * What a person decides about, as they were shown it: one of `waiting`, or a form. It can be another
 * one by the time the decision is carried out, because the person's details changed, or because
 * upstream had a new broker list, which it also takes in at the start of a decision. Then the decision
 * is not about what waits now, and the person has to look again.
 *
 * A job record cannot keep a letter. A job that keeps a hash of it compares that with the record when
 * it runs, and passes the letter that it read there.
 */
export type ShownLetter = WaitingLetter | ShownForm;

/** Fails to compile when `WaitingLetter` has a field that is not here. */
const LETTER_FIELDS: Readonly<Record<keyof WaitingLetter, true>> = {
  ref: true,
  followUp: true,
  kind: true,
  brokerName: true,
  to: true,
  subject: true,
  text: true,
  byHandOnly: true,
};

/**
 * Whether these are the same letters, each the same in every field. Their order does not count: it
 * changes when a mail server refuses one, and the person agreed to the letters and not to an order.
 */
export function areSameLetters(
  some: readonly WaitingLetter[],
  others: readonly WaitingLetter[],
): boolean {
  const nameOf = ({ ref, followUp }: LetterId): string => JSON.stringify([ref, followUp ?? null]);
  const byName = new Map(others.map((letter) => [nameOf(letter), letter]));
  const fields = Object.keys(LETTER_FIELDS) as (keyof WaitingLetter)[];
  return (
    some.length === others.length &&
    new Set(some.map(nameOf)).size === some.length &&
    some.every((letter) => {
      const other = byName.get(nameOf(letter));
      return other !== undefined && fields.every((field) => letter[field] === other[field]);
    })
  );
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

/** A line in the history of a request that says that something went. */
export interface WentLine {
  /** Its place in `log`, from 0. */
  readonly line: number;
  readonly what: 'first-letter' | 'answer' | 'reminder' | 'final-notice';
}

/** A request as read from upstream; `state` is upstream's own state name, not yet mapped. */
export interface UpstreamRequest {
  readonly ref: RequestRef;
  /** Upstream's key for the broker. It stays the same when the broker's name changes. */
  readonly brokerKey: string;
  readonly brokerName: string;
  /** The broker is the person's own phone company, which is asked for an opt-out only. */
  readonly ownPhoneCompany: boolean;
  /** A `draft` with a `sentAt` went before, and its letter waits to go again. */
  readonly state: string;
  readonly via: 'email' | 'form' | 'unknown';
  /** Upstream's key for the law that the letter cites. */
  readonly law?: string;
  /** When the letter went or the form was submitted. A letter that goes again keeps it. */
  readonly sentAt?: Date;
  readonly dueAt?: Date;
  /**
   * The days from `sentAt` to `dueAt`, which is how long upstream waits before a reminder. It is read
   * from the request and not from the place data by `law`, because upstream stops the count on some
   * days: a letter of 29 December to New Zealand waits 52 days, and the number for the place is 35.
   * After a letter that went again, it still counts from the first time.
   *
   * Left out while the record has no due date, which is so until the letter goes. No reminder comes
   * without one, so a reader then names no number, and does not take the one for the place instead.
   */
  readonly reminderAfterDays?: number;
  readonly answer: AnswerProgress;
  /**
   * Means nothing once the request has a result, such as `done`, `refused` or `no_record`. It can
   * still be `not_written` then, although no reminder comes.
   */
  readonly reminder: ReminderProgress;
  /** When a reminder was written, or when it went. Only `reminder` says which. */
  readonly remindedAt?: Date;
  readonly noticeDueAt?: Date;
  /**
   * The last letter that went. `unknown` when one went and upstream no longer has it, or it cannot be
   * told from one that did not go. Left out when none went. Upstream does not record the address.
   */
  readonly sentLetter?: SentLetter | 'unknown';
  /** The `Message-ID` of each letter that upstream sent, the last ten at most. Left out when it has none. */
  readonly letterIds?: readonly string[];
  /**
   * The lines of `log` that say that something went, in their order. Left out when there are none. Upstream
   * writes the same line for a letter that the person marked as sent, and for one that a company answered
   * while it waited. Only a new one of `letterIds` says that a letter was mailed.
   */
  readonly wentLines?: readonly WentLine[];
  /**
   * The lines of `log` that say that a reply was read, in their order. Upstream writes one for each reply that
   * it acted on, and takes none back. Left out when there are none.
   */
  readonly replyLines?: readonly ReplyLogLine[];
  /**
   * The newest line that says that the letter went, when something had gone before and a reply stands right
   * behind it. Upstream writes both when a reply comes while the letter waits to go again. It writes the same
   * when the letter went and a reply came next, so only who knows what was done can tell the two apart.
   */
  readonly perhapsNotSent?: PerhapsNotSent;
  /** The details that upstream has of the person, and the texts that it wrote with them or with earlier ones. */
  readonly details?: {
    readonly now: DetailPrints;
    readonly texts: readonly TextDetails[];
    /** The one of the first letter. Each follow-up has it again. Left out when there is none. */
    readonly subject?: SubjectDetails;
  };
  /** The newest line of `log` that says that a follow-up was set aside, by the person or by upstream itself. */
  readonly setAside?: {
    readonly line: number;
    readonly what: Exclude<WentLine['what'], 'first-letter'>;
  };
  /**
   * Somebody said before that the form of this request demands an identity document. To say it a second time
   * can make upstream write a final notice, as if the company had asked twice.
   */
  readonly formDemandsId?: true;
  /** From where the company writes. Left out when upstream knows no address of it. */
  readonly answersFrom?: AnswersFrom;
  /** What goes into the broker's form, or went into it. */
  readonly formText?: string;
  /** Upstream's dated history lines, oldest first, exactly as written. */
  readonly log: readonly string[];
  readonly theirRef?: string;
  readonly bouncedTo?: string;
  /** The mail server refused a letter of this request. It goes last the next time. */
  readonly sendRefused: boolean;
}

export interface PerhapsNotSent {
  /** Its place in `log`. */
  readonly line: number;
  /** Such as `2026-12-29`. Left out when the line does not say it. */
  readonly day?: string;
  /** The letter and the address of the company, as they are now. Left out when upstream has it no more. */
  readonly letter?: Pick<WaitingLetter, 'to' | 'subject' | 'text'>;
}

/** What upstream writes into a text about the person. */
export type DetailPart =
  | 'name'
  | 'addresses'
  /** City, region and country. */
  | 'where'
  /** What the law follows from. */
  | 'place'
  /** That of the request, which names the authority. It stays after most moves, but not between places in the EU. */
  | 'law';
/** For each of them something that is another one as soon as it changes. It is only compared. */
export type DetailPrints = Readonly<Record<DetailPart, string>> & {
  /**
   * Which first letter upstream writes for `place`. It is the same one for two places whose letters are the same
   * word for word, such as the EU and a country of it. Left out when nobody can tell.
   */
  readonly letter?: string;
};

export interface TextName {
  /** `letter` is the first one, also when it went and waits to go again. */
  readonly what: 'letter' | 'form' | 'follow-up';
  /** `LetterId.followUp`. */
  readonly followUp?: string;
}

/** One text that upstream has for a request. */
export interface TextDetails extends TextName {
  /** Is another one for another text. */
  readonly text: string;
  /** What a text of this kind says about the person. */
  readonly has: readonly DetailPart[];
  /** Nobody knows whether it says all of these. */
  readonly isCertain?: false;
  /** `SubjectDetails.text` of the subject that it has behind "Re: ". Only of a follow-up that has exactly that. */
  readonly continues?: string;
}

/** The subject of a first letter. */
export interface SubjectDetails {
  /** Is another one for another subject. */
  readonly text: string;
  /** What a subject of this kind says about the person. Empty also when nobody knows the kind. */
  readonly has: readonly 'name'[];
}

export interface ReplyLogLine {
  /** Its place in `log`. */
  readonly line: number;
  /** `BrokerReply.kind` */
  readonly kind: string;
  /** When upstream wrote it, such as `2026-12-29`, by the clock of the server. Left out when it is odd. */
  readonly day?: string;
}

/** Whose mail upstream takes for an answer of a company. Everything is in small letters. */
export interface AnswersFrom {
  readonly address: string;
  /** The domains of the company itself. None when it only has an address where anybody can have one. */
  readonly ownDomains: readonly string[];
  /**
   * Mail from these and from what is below them. It has the company's own domains, and those of services that
   * answer such requests for many companies. So a mail counts only if it names the request as well.
   */
  readonly domains: readonly string[];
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
  /** Its address, from the broker list or from the broker's own reply. Empty if there is none. */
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
  /**
   * Nothing was recorded: the person has to say which request it answers. If they did, the text names
   * only requests to other brokers, which are then in `mayAnswer`.
   */
  | {
      readonly recorded: false;
      readonly because: 'which-request';
      readonly mayAnswer: readonly RequestRef[];
    }
  /**
   * Nothing was recorded: the letter or form of this request still waits. Upstream would take the reply
   * as proof that it went, and would never send it. If the person sent it, they mark it as sent first.
   *
   * This is also the answer for a letter that went, and waits to go again to a new address, when the
   * reply is to the first one. The person can then only add it once the letter went or is marked as sent.
   */
  | { readonly recorded: false; readonly because: 'still-waits'; readonly ref: RequestRef };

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
  /** Nothing goes while a first letter waits for a company that is not one of these. */
  readonly chosen: ChosenCompanies;
  /**
   * Whether the person agreed that first letters may go to companies that do not have them yet.
   * Without it, nothing goes while a first letter waits, not even a follow-up. One that is
   * `byHandOnly` does not count. Upstream itself asks only until one letter went, and from then on has
   * no way to send follow-ups alone.
   */
  readonly acceptFirstLetterWarning: boolean;
  /** At most this many first letters, and at least 1. Follow-ups always go. */
  readonly limit?: number;
  /**
   * The person saw that the mail server refuses, or that nobody can tell, and sends all the same. Then it
   * is not asked first. One that does refuse uses up two of the follow-ups that wait, or one first letter.
   */
  readonly sendAllTheSame?: boolean;
}

export interface SendResult {
  /** In the order they went. */
  readonly sent: readonly LetterId[];
  /**
   * The mail server refused the address. Upstream takes it for one that does not exist, unless the mail
   * server says that it is about the sender or its own rules: those are in `refused`. This also names what else waited for the same request:
   * upstream takes that off its queue and does not try it. If there is a page of the company on record,
   * the request goes on as a form, although that page often is none.
   */
  readonly bounced: readonly LetterId[];
  /**
   * Those of `bounced` whose address may well exist. Many mail servers do not say what a refusal is
   * about, and upstream keeps no word of these. So the app goes by what came before and after: these
   * were refused two or more in a row, or the mail server refused every address. More often that is about
   * the person's own address, or the mail server refuses everyone. Upstream has no way to bring such a
   * letter back.
   */
  readonly doubtfulBounces: readonly LetterId[];
  /**
   * The letters whose address the mail server refused when it was asked, before anything went, and that
   * still wait. When it then took another address, the send began, so one that the send came to is not
   * here but in one of the lists above, and neither is one that may have gone. Left out when that leaves
   * none, or when it refused none for a reason that is about the address.
   */
  readonly refusedWhenAsked?: readonly LetterId[];
  /**
   * The mail server did not take these. They still wait, with one exception: when a first letter goes,
   * upstream also counts the follow-ups of its request as sent that the mail server refused before. The
   * letter in `stoppedAt` is not among them. When it failed and could not name that letter, it can be one
   * of these.
   *
   * They go last from then on, answers before first letters, and three refusals in a row end a call. So
   * one that would go now is never tried again behind three letters that are refused each time, answers or
   * first letters. It goes once the person sets aside those that are named here each time, or marks them
   * as sent. A letter that is set aside never goes: see `setAside`.
   */
  readonly refused: readonly LetterId[];
  /** First letters that wait for the person to accept the warning. If there are any, nothing went. */
  readonly heldForConsent: number;
  /**
   * Why it stopped early. Left out when everything was tried that `limit` lets go, except with
   * `addresses-refused`: that is also there when no letter is left. It says nothing about letters
   * that upstream keeps back by its rules by region, because the record does not show them.
   */
  readonly stopped?: MailProblem;
  /**
   * Letters that may have gone, although they are not in `sent`. Tell the person before they send
   * again, because a broker can then get a letter twice.
   *
   * - `none`: `sent` has all of them.
   * - `one`: it failed or was cut off, and the mail server may have taken one more letter. So it is too
   *   when the app ended a batch and could not make sure that this was between two letters.
   * - `any`: it began, and the person's record cannot be read since, or it does not tell what became of
   *   several letters. Any approved letter may have gone.
   *
   * `prepare` has to be told which letters may have gone, until the person has said what happened.
   */
  readonly mayHaveGone: 'none' | 'one' | 'any';
  /**
   * The letter that it was at when it stopped, if that is known. It still waits. With
   * `mayHaveGone: 'one'` it is the one that may have gone. It is left out when the trouble was not with
   * one letter, for example a wrong password. Letters go in the same order each time, so the next send
   * comes to this one again. If it stops there each time, the others go once the person leaves this one
   * out or sends it by hand.
   */
  readonly stoppedAt?: LetterId;
}

export interface ReadRepliesResult {
  readonly replies: readonly BrokerReply[];
  /**
   * Mail that changed nothing. The person has to look at it in their mailbox. One without a request and a
   * subject was read and never named, because upstream was cut off after that. It can be about something
   * else.
   */
  readonly unconfirmed: readonly UnconfirmedMail[];
  /**
   * Requests whose letter upstream now counts as sent, only because another reply came in while it
   * waited to go to a new address. Nobody sent it, and it no longer waits.
   */
  readonly takenAsSent: readonly RequestRef[];
  /** Mailboxes in the settings that do not exist. The others were read. */
  readonly foldersNotFound: readonly string[];
  /**
   * Why it stopped early. Upstream saves what it read only once, at the end. Usually nothing was saved
   * then, `replies` is empty, and the next time reads the same mail again.
   *
   * When it stopped after the save, that mail is not read again. `replies` then has what the record
   * tells about it, without an `unsendableAnswer`, and `unconfirmed` has only how much mail there was
   * beside it.
   */
  readonly stopped?: MailProblem;
}

export interface UnconfirmedMail {
  readonly ref?: RequestRef;
  readonly subject?: string;
}

/** Why sending or reading mail stopped early. */
export type MailProblem =
  /** The mail server refused the login. */
  | 'wrong-password'
  /**
   * The mail server does not let this person send, or not from this address. No letter was used up by it,
   * and every further try gets the same answer until the person or their provider changes something.
   */
  | 'sender-refused'
  /**
   * Nobody can tell whether the mail server takes letters from this person: it was asked before anything
   * went, and its answer was odd, or the app failed to ask. That is no refusal. Every letter still waits,
   * and the person can try again or send all the same.
   */
  | 'sender-not-checked'
  /**
   * The mail server does not answer, went away in the middle, or does not offer the encryption and the
   * login that the settings ask for. It says nothing about the password, except when the check before a send
   * finds that it hung up right after it got the password: a wrong password is then the most likely reason.
   */
  | 'server-unreachable'
  /**
   * The app did not connect to one of the two mail servers: nobody knows its name, or it is not on the
   * internet or at an unusual port, and no admin allowed it. The person is not told which of these it is.
   */
  | 'server-not-usable'
  | 'bad-certificate'
  /** The person's mail provider takes no more letters for now. */
  | 'sending-limit'
  /**
   * The mail server does not take the letter in `stoppedAt` for now, and named no limit. That can be about
   * its address, for example when the domain cannot be found, or about the mail server's own rules. The
   * letter still waits. Without `stoppedAt`, it was asked before anything went, and takes none for now.
   */
  | 'refused-for-now'
  /**
   * The mail server cannot send to the address of the letter in `stoppedAt`, or, when that is left out,
   * from the person's own.
   */
  | 'address-not-supported'
  /**
   * The mail server refused the address of each letter that it got last, and took none after them, or its
   * answer was no clear yes, which upstream takes for a refusal. That can be a missing address. More often the mail server does not accept the person's own address, or
   * refuses everyone. Those letters are in `doubtfulBounces`. The others still wait: every further try can
   * cost one more, so the person has to look into it first. When it was asked before anything went, all of
   * them still wait, and `refusedWhenAsked` names those that it was asked about.
   */
  | 'addresses-refused'
  /** Another run holds the person's folder. Nothing more was tried. */
  | 'busy'
  /**
   * There is no room to record what goes or what was read, for example because the disk is full. Without
   * it, upstream would send the same letter again with every further send, so nothing more was tried.
   */
  | 'disk-full'
  /** What waits is not what the person agreed to. Nothing more was tried. */
  | 'letters-changed'
  /**
   * After the mailbox check nobody could use the person's record any more, for example because the mail
   * in it made the record too large. So the person has the record from before the check again, exactly as
   * it was, and nothing counts as read. The next check reads the same mail, and most likely ends the same
   * way until somebody moves mail out of the mailbox. No letter went.
   */
  | 'record-put-back'
  /**
   * The person has no consent that counts, or not the one that the send began with, or nobody can tell. No
   * other letter went after that was found. What had not gone still waits. It must not go by itself once the
   * owner agrees again: it was approved under the consent before, so somebody has to look at it first.
   */
  | 'no-consent'
  /**
   * A first letter waits for a company that is not chosen any more, although the person agreed to it
   * before. Nothing went. The next `prepare` takes it out, and then the person looks at what is left.
   */
  | 'not-chosen'
  /**
   * Upstream did not get to the end of the mailbox: it was over the time limit, or ended with an error
   * of its own. As with every other reason, only a person starts it again.
   */
  | 'mailbox-not-read'
  /**
   * Any other reason, or it was cut off. This is also the reason when the mail server refused three letters
   * in a row for their text or by its rules, and others did not have their turn. Those that were never refused get theirs
   * with the next send, or after a few more. For the rest, see `refused`.
   */
  | 'interrupted';

export type UpstreamProblem =
  /**
   * Upstream does not accept what it was given. Nothing changed, except that upstream may have updated
   * its broker list first.
   */
  | 'refused'
  /** Another run holds the person's folder. Nothing changed. */
  | 'busy'
  /**
   * The person's record is there, and cannot be read: it is damaged, too large, or not an ordinary
   * file. No job can run until somebody puts it right. It never means that nothing was sent.
   */
  | 'unreadable-record'
  /**
   * The person's folder has mail settings of upstream's own, which the app never makes. Jobs get their
   * settings from the app alone, so none can run until somebody takes that file away.
   */
  | 'other-mail-settings'
  /**
   * This version does not know the place of the person, most likely because they chose it in a newer one.
   * Upstream was not started and the mail server was not asked, so nothing changed. It is so for every job
   * until the newer version runs again, or `setProfile` gets a place that is on the list. `JOB-09`.
   */
  | 'unknown-place'
  /**
   * The same for the law of a request, once the person has another place: only for a send while the first
   * letter of such a request waits, and for a look for replies while such a request that went is open. Until
   * the newer version runs again, no other place changes that. `JOB-09`.
   */
  | 'unknown-law'
  /**
   * The system did not read or save something, for example because the disk is full. Part of the work
   * may be saved.
   */
  | 'disk'
  /**
   * The app could not limit what the job can do, so it did not start upstream. Upstream and the mailbox
   * have nothing to do with it, and the next job most likely fails for the same reason. The code says
   * what the operator can do. Like any other problem, it is no proof that upstream did nothing.
   */
  | 'no-sandbox'
  /**
   * Upstream did not start, failed, was cut off or was told to stop. Its work may be saved all the
   * same.
   */
  | 'not-finished';

/**
 * Why upstream did not do what it was asked. The message is for the operator. It holds nothing from
 * the person's record, no path and none of upstream's own words, which can repeat personal details.
 * There is no `cause`, for the same reason.
 */
export class UpstreamError extends ProblemError {
  constructor(
    readonly problem: UpstreamProblem,
    message: string,
    /** For a problem that the operator can do something about. */
    problemCode: ProblemCode = 'APP-01',
  ) {
    super(problemCode, message);
    this.name = 'UpstreamError';
  }
}
