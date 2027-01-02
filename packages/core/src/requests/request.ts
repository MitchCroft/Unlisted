import type { DetailPrints, TextName, UpstreamRequest, WaitingLetter } from '../ports/upstream.js';

/**
 * What the app keeps of a request to show it in a list. These are facts and not a status, because a
 * status goes out of date by itself: `statusOf` works it out when somebody looks.
 */
export interface RequestSummary extends Pick<
  UpstreamRequest,
  | 'ref'
  | 'brokerKey'
  | 'brokerName'
  | 'ownPhoneCompany'
  | 'state'
  | 'via'
  | 'law'
  | 'sentAt'
  | 'dueAt'
  | 'reminderAfterDays'
  | 'answer'
  | 'reminder'
  | 'remindedAt'
  | 'noticeDueAt'
  | 'sendRefused'
  | 'noLongerHandled'
> {
  /** A letter of this request waits that approving does not send, so the person sends it. */
  readonly byHandOnly: boolean;
  /**
   * Upstream has no checked way to reach the broker, and sends it nothing. Its record does not say so, so this is
   * from the last time that the app asked (`ListNotCovered`), and `list` and `find` put it beside the rest.
   */
  readonly notCovered?: true;
  /** Left out while the app has not noted it. `oldDetailsOf` tells what it says of a text. */
  readonly details?: KnownDetails;
  /** The newest line of `log`. */
  readonly lastEvent?: string;
}

/** With which details of the person the texts of a request were written. Upstream's record does not say so. */
export interface KnownDetails {
  /** Those that upstream had when the record was read. */
  readonly now: DetailPrints;
  readonly texts: readonly KnownText[];
  /**
   * The subject of the first letter, which each follow-up continues. It has a print of its own, because upstream can
   * put another text in the place of that letter and keep its subject. `with` is as in `KnownText`.
   */
  readonly subject?: { readonly text: string; readonly with?: Partial<DetailPrints> };
  /** A follow-up that upstream set aside by itself, because the person lives elsewhere now. */
  readonly setAside?: NonNullable<UpstreamRequest['setAside']> & {
    /** When the change of the details began. */
    readonly at: Date;
  };
}
export interface KnownText extends TextName {
  /** `TextDetails.text` */
  readonly text: string;
  /** What it says about the person, as that was when it was written. Left out when nobody can tell. */
  readonly with?: Partial<DetailPrints>;
  readonly isCertain?: false;
  /** `TextDetails.continues` */
  readonly continues?: string;
}

/** All that the app keeps of a request, apart from its letters. */
export interface KnownRequest
  extends RequestSummary, Pick<UpstreamRequest, 'log' | 'theirRef' | 'bouncedTo' | 'formText'> {
  /** The newest of `letterIds`. A later one says that another letter was mailed. */
  readonly lastLetterId?: string;
  readonly notSent?: LetterNotSent;
}

/**
 * A letter that was to go again and that upstream counts as sent although nothing sent it, because the company
 * wrote again first. Upstream's record does not say so. `RequestReadModel` finds it where it is certain which
 * job made the change, and keeps it until the letter waits once more or goes.
 */
export interface LetterNotSent {
  /** The line of `log` that says that it went. */
  readonly line: number;
  /** When the look for replies began that led to it. */
  readonly at: Date;
  /** Left out when upstream had it no more. */
  readonly letter?: Pick<WaitingLetter, 'to' | 'subject' | 'text'>;
}

/** A letter that went. */
export interface KeptLetter extends Pick<
  WaitingLetter,
  'ref' | 'followUp' | 'kind' | 'brokerName' | 'text'
> {
  /** Left out when the app was not there when it went: upstream does not record the address. */
  readonly to?: string;
  /** Left out when upstream had replaced it before the app saw it. */
  readonly subject?: string;
  /** Left out like the address. Upstream only records when the first letter of a request went. */
  readonly sentAt?: Date;
}
