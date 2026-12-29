import type { UpstreamRequest } from '@unlisted/core';

/**
 * The adapter's view of one person's `state.json`. Upstream has no schema version, so nothing here
 * depends on one: what is missing is absent, and what is not understood is kept in `extra`.
 */
export interface UpstreamStateView {
  readonly requests: readonly RequestView[];
  /** Follow-ups waiting to be sent (answers, final notices, reminders). First letters are not here. */
  readonly queuedMail: readonly QueuedMail[];
}

/** What the state file says of a request. The rest of `UpstreamRequest` is worked out in `record.ts`. */
export interface RequestView extends Omit<
  UpstreamRequest,
  'sentLetter' | 'formText' | 'answer' | 'reminder' | 'reminderAfterDays' | 'ownPhoneCompany'
> {
  readonly subject?: string;
  readonly body?: string;
  /** The emailed letter, kept by upstream when `body` was replaced by text for the broker's form. */
  readonly emailBody?: string;
  readonly draftPath?: string;
  /** What has been answered so far, for example `wants_id` or `final_notice`. */
  readonly answers: readonly string[];
  readonly sentIds: readonly string[];
  /** The state to return to, while `form_blocked` or `form_followup`. In any other it is out of date. */
  readonly formPrevious?: string;
  /** True when the request goes through the broker's form (input to `mapStatus`). */
  readonly hasFormSheet: boolean;
  /** Every key the reader does not know, or whose value has an unexpected type, untouched. */
  readonly extra: Readonly<Record<string, unknown>>;
}

export interface QueuedMail {
  readonly ref: string;
  /** Upstream's label, for example `answer-wants_id`, `final-notice` or `reminder`. */
  readonly label: string;
  readonly subject?: string;
  readonly body?: string;
  /** As for a request: every key not known, or of an unexpected type, untouched. */
  readonly extra: Readonly<Record<string, unknown>>;
}
