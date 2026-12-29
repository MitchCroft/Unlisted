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

/** Everything about a request but its reminder. */
export interface RequestFacts {
  readonly upstreamState: string;
  /** True when the request goes through the broker's form rather than by email. */
  readonly hasFormSheet: boolean;
  /** True for a request to the person's own phone company, which asks for an opt-out only. */
  readonly ownPhoneCompany: boolean;
  readonly answer: AnswerProgress;
  /**
   * How long upstream waits for this request: the days from when it was sent to its own due date, not
   * the usual number for the place, which can be shorter. It is not a legal deadline.
   */
  readonly reminderAfterDays: number;
  /** Upstream's name for the regulator, or null where it has none. */
  readonly regulator: string | null;
}

/** Each stage of the reminder asks for what decides the list, so that a caller cannot forget it. */
export type ReminderFacts =
  | { readonly reminder: Extract<ReminderProgress, 'not_written' | 'none'> }
  | {
      readonly reminder: Extract<ReminderProgress, 'queued'>;
      /**
       * True only if the reminder goes without the person. That is false without autopilot, and also
       * while something holds autopilot back: an answer that waits for review, a paused person, or a
       * letter that upstream leaves to be sent by hand.
       */
      readonly autopilotSendsIt: boolean;
    }
  | {
      readonly reminder: Extract<ReminderProgress, 'sent'>;
      /** When it went: upstream sets its time again on sending. Undefined where it has none. */
      readonly remindedAt: Date | undefined;
      readonly now: Date;
    };

export type StatusInput = RequestFacts & ReminderFacts;

/** How long upstream waits after the reminder went before it names the regulator. */
export const DAYS_AFTER_REMINDER = 14;
const DAY_IN_MS = 24 * 60 * 60 * 1000;

const REMINDER_WAITS = 'A reminder is written and waits to be sent.';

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
      return (
        movedByReminder(input) ??
        mapped(
          'waiting_on_broker',
          input.hasFormSheet ? 'Form submitted and waiting' : 'Sent and waiting',
          whatComesNext(input),
        )
      );
    case 'suppressed':
      return optedOut(input);
    case 'done':
      // The person's own phone company was asked to keep the account, so nobody claims a deletion.
      return mapped(
        'they_say_resolved',
        input.ownPhoneCompany ? 'They say it is done' : 'They say deleted',
      );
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
  if (input.hasFormSheet) return mapped('they_say_resolved', label);
  return (
    movedByReminder(input, 'So far they say only that you are opted out.') ??
    mapped('waiting_on_broker', label, whatComesNext(input))
  );
}

/** Upstream says `answered` as soon as it writes the answer, and leaves it so if none goes. */
function answered(input: StatusInput): StatusView {
  switch (input.answer) {
    case 'queued':
      return mapped('needs_you', 'Answer drafted');
    case 'sent':
      return (
        movedByReminder(input) ??
        mapped('waiting_on_broker', 'Answer sent and waiting', whatComesNext(input))
      );
    case 'set_aside': {
      const notSent = 'The answer was not sent.';
      return (
        movedByReminder(input, notSent) ??
        mapped('waiting_on_broker', 'Answer set aside', `${notSent} ${whatComesNext(input)}`)
      );
    }
    case 'not_sent':
      // The broker waits for the person, so this stays with them. Upstream names the regulator too.
      return mapped(
        'needs_you',
        'Answer not sent',
        joined('The broker asked for something, and no answer went from here.', complaint(input)),
      );
  }
}

/**
 * The reminder takes a waiting request to another list when it needs the person's approval, and when
 * it brought no result. `known` keeps what the label it replaces said about the broker.
 */
function movedByReminder(input: StatusInput, known?: string): StatusView | undefined {
  if (input.reminder === 'queued' && !input.autopilotSendsIt) {
    return mapped('needs_you', 'Reminder ready', joined(known, REMINDER_WAITS));
  }
  const next = complaint(input);
  return next === undefined
    ? undefined
    : mapped('needs_escalation', 'No result after the reminder', joined(known, next));
}

/**
 * Who to complain to once the days after the reminder are over. As upstream does, this counts whole
 * days of 24 hours from the sending, whatever the broker wrote in between, and names nobody where
 * the place has no regulator or an answer still waits to go.
 */
function complaint(input: StatusInput): string | undefined {
  if (input.reminder !== 'sent' || input.regulator === null || input.answer === 'queued') return;
  // Without a readable date this is NaN, which is never more than the 14 days.
  const waited = input.now.getTime() - (input.remindedAt?.getTime() ?? Number.NaN);
  const isOver = waited > DAYS_AFTER_REMINDER * DAY_IN_MS;
  if (!isOver) return;
  return `The reminder went more than ${String(DAYS_AFTER_REMINDER)} days ago. You can complain to ${input.regulator}.`;
}

function whatComesNext(input: StatusInput): string {
  switch (input.reminder) {
    case 'not_written':
      return `We wait ${String(input.reminderAfterDays)} days before a reminder.`;
    case 'queued':
      return REMINDER_WAITS;
    case 'sent':
      return input.regulator === null
        ? 'The reminder has gone. We have no regulator to name for this place.'
        : `The reminder has gone. We wait ${String(DAYS_AFTER_REMINDER)} days after it for a result, then tell you who to complain to: ${input.regulator}.`;
    case 'none':
      return 'No reminder will go to this broker.';
  }
}

function joined(...sentences: readonly (string | undefined)[]): string {
  return sentences.filter((sentence) => sentence !== undefined).join(' ');
}

function mapped(bucket: Bucket, label: string, note?: string): StatusView {
  return { kind: 'mapped', bucket, label, ...(note === undefined ? {} : { note }) };
}
