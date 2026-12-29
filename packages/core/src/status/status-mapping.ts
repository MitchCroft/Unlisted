/**
 * Maps upstream request states to the dashboard buckets (docs/design.md, Status model, State
 * mapping). The app says "they say" for broker claims and never "deleted" on its own authority.
 */
export type Bucket =
  'needs_you' | 'waiting_on_broker' | 'they_say_resolved' | 'needs_escalation' | 'closed';

export type StatusView =
  | {
      readonly kind: 'mapped';
      readonly bucket: Bucket;
      readonly label: string;
      /** What happens next, or what the label leaves open. Shown with the label. */
      readonly note?: string;
    }
  /** A state that a later upstream version added and nobody has placed yet. */
  | { readonly kind: 'unmapped'; readonly upstreamState: string };

/**
 * What became of the newest answer to the broker. `not_sent` is every other case: there was none, or
 * upstream wrote one and had no address to send it to.
 */
export type AnswerProgress = 'queued' | 'sent' | 'set_aside' | 'not_sent';

/**
 * Upstream reminds once. It records a reminder as made when it writes it, so `sent` also needs the
 * mail queue to hold no reminder for the request. `none` is a request that upstream will not
 * remind about, for example because the person skipped the broker. Answers can still go to it.
 */
export type ReminderProgress = 'not_written' | 'queued' | 'sent' | 'none';

export interface StatusInput {
  readonly upstreamState: string;
  /** True when the request goes through the broker's form rather than by email. */
  readonly hasFormSheet: boolean;
  /** True for a request to the person's own phone company, which asks for an opt-out only. */
  readonly ownPhoneCompany: boolean;
  readonly answer: AnswerProgress;
  readonly reminder: ReminderProgress;
  /**
   * How long upstream waits for this request: the days from when it was sent to its own due date, not
   * the usual number for the place, which can be shorter. It is not a legal deadline.
   */
  readonly reminderAfterDays: number;
  /** Upstream's name for the regulator, or null where it has none. */
  readonly regulator: string | null;
}

/** How long upstream waits after the reminder went before it names the regulator. */
export const DAYS_AFTER_REMINDER = 14;

export function mapStatus(input: StatusInput): StatusView {
  switch (input.upstreamState) {
    case 'draft':
      return input.hasFormSheet
        ? mapped('needs_you', 'Form needed')
        : mapped('needs_you', 'Draft ready');
    case 'form':
      return mapped('needs_you', 'Form needed');
    case 'form_blocked':
      return mapped('needs_you', 'Form problem: try again, or find a different way');
    case 'form_followup':
      return mapped('needs_you', 'Answer drafted');
    case 'answered':
      return answered(input);
    case 'sent':
    case 'acknowledged':
      return mapped(
        'waiting_on_broker',
        input.hasFormSheet ? 'Form submitted and waiting' : 'Sent and waiting',
        whatComesNext(input),
      );
    case 'suppressed':
      return optedOut(input);
    case 'done':
      return mapped('they_say_resolved', 'They say deleted');
    case 'no_record':
      return mapped('they_say_resolved', 'They say they hold nothing');
    case 'refused':
      return mapped('needs_escalation', 'Refused twice');
    case 'id_wall':
      return mapped('needs_escalation', 'Their only form demands ID');
    case 'bounced':
      return mapped('closed', 'Their email address does not work');
    default:
      return { kind: 'unmapped', upstreamState: input.upstreamState };
  }
}

/**
 * Only the person's own phone company was asked for no more than an opt-out. Upstream also settles a
 * request made through a form, although the form asked for deletion too.
 */
function optedOut(input: StatusInput): StatusView {
  if (input.ownPhoneCompany) return mapped('they_say_resolved', 'They say you are opted out');
  const label = 'They say you are opted out. Deletion not confirmed';
  return input.hasFormSheet
    ? mapped('they_say_resolved', label)
    : mapped('waiting_on_broker', label, whatComesNext(input));
}

/** Upstream says `answered` as soon as it writes the answer, and leaves it so if none goes. */
function answered(input: StatusInput): StatusView {
  switch (input.answer) {
    case 'queued':
      return mapped('needs_you', 'Answer drafted');
    case 'sent':
      return mapped('waiting_on_broker', 'Answer sent and waiting', whatComesNext(input));
    case 'set_aside':
      return mapped(
        'waiting_on_broker',
        'Answer set aside',
        `The answer was not sent. ${whatComesNext(input)}`,
      );
    case 'not_sent':
      return mapped(
        'needs_you',
        'Answer not sent',
        'The broker asked for something, and no answer went from here.',
      );
  }
}

function whatComesNext({ reminder, reminderAfterDays, regulator }: StatusInput): string {
  switch (reminder) {
    case 'not_written':
      return `We wait ${String(reminderAfterDays)} days before a reminder.`;
    case 'queued':
      return 'A reminder is written and waits to be sent.';
    case 'sent':
      return regulator === null
        ? 'The reminder has gone. We have no regulator to name for this place.'
        : `The reminder has gone. We wait ${String(DAYS_AFTER_REMINDER)} days after it for a result, then tell you who to complain to: ${regulator}.`;
    case 'none':
      return 'No reminder will go to this broker.';
  }
}

function mapped(bucket: Bucket, label: string, note?: string): StatusView {
  return { kind: 'mapped', bucket, label, ...(note === undefined ? {} : { note }) };
}
