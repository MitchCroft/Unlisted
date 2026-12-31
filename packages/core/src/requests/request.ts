import type { UpstreamRequest, WaitingLetter } from '../ports/upstream.js';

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
> {
  /** A letter of this request waits that approving does not send, so the person sends it. */
  readonly byHandOnly: boolean;
  /** The newest line of `log`. */
  readonly lastEvent?: string;
}

/** All that the app keeps of a request, apart from its letters. */
export interface KnownRequest
  extends RequestSummary, Pick<UpstreamRequest, 'log' | 'theirRef' | 'bouncedTo' | 'formText'> {
  /** The newest of `letterIds`. A later one says that another letter was mailed. */
  readonly lastLetterId?: string;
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
