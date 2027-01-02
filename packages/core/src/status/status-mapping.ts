import type { Meaning, Wants } from '../replies/meaning.js';
import type { CountedRequest } from '../requests/counted-as-sent.js';
import type { KeptBackReason } from '../requests/kept-back.js';
import {
  hasTheLetter,
  whyNothingToDo,
  type NoLongerHandled,
} from '../requests/no-longer-handled.js';

/**
 * Maps upstream request states to the dashboard buckets (docs/design.md, Status model, State
 * mapping). The app says "they say" for broker claims and never "deleted" on its own authority.
 */
export type Bucket =
  'needs_you' | 'waiting_on_broker' | 'they_say_resolved' | 'needs_escalation' | 'closed';

/** The names of the groups on every screen. */
export const BUCKET_NAMES: Readonly<Record<Bucket, string>> = {
  needs_you: 'Needs you',
  waiting_on_broker: 'Waiting for them',
  they_say_resolved: 'They say resolved',
  needs_escalation: 'You can complain',
  closed: 'Closed',
};

/**
 * The label, under "Needs you", of a request with a reply that waits to be read (`waitsToBeRead`).
 * `mapStatus` never gives it, because the facts of a request do not hold its replies: whoever has both
 * puts it there.
 */
export const REPLY_TO_READ = 'Reply to read';
/** The same for a request with a stored reply that is damaged, when nothing else of it needs somebody. */
export const REPLY_DAMAGED = 'Reply cannot be read';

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

/** What became of the newest answer to the broker, whatever state the request is in. */
export type AnswerProgress =
  /** It waits: the next send takes it, or the person sends it by hand. */
  | 'queued'
  | 'sent'
  | 'set_aside'
  /** There was none, or upstream wrote one that no send takes, such as one without an address. */
  | 'not_sent'
  /** One was written, and the record does not tell what became of it. */
  | 'unknown';

/**
 * What became of the reminder. Upstream reminds once, and records a reminder as made when it writes it.
 * Answers can still go to a broker that gets no reminder.
 */
export type ReminderProgress =
  | 'not_written'
  /** It waits: the next send takes it, the person sends it by hand, or it is a form to submit. */
  | 'queued'
  | 'sent'
  /**
   * One was there for the person to submit, and a reply took the request on before they did. So none went,
   * and upstream writes no other. It names the regulator all the same, as if the broker had been reminded.
   */
  | 'never_went'
  /** None went, and none will go, for example because the person skipped the broker. */
  | 'none'
  /** One went, and upstream does no more about it, because the broker was skipped or taken off since. */
  | 'no_further'
  /** One was written, and the record does not tell whether it went. */
  | 'unknown';

/** Everything about a request but its reminder. */
export interface RequestFacts {
  readonly upstreamState: string;
  /** True when the request goes through the broker's form rather than by email. */
  readonly hasFormSheet: boolean;
  /** True for a request to the person's own phone company, which asks for an opt-out only. */
  readonly ownPhoneCompany: boolean;
  /**
   * True when a letter waits that approving does not send, because upstream leaves the letters to this
   * broker to the person: `byHandOnly` of a waiting letter of this request.
   */
  readonly byHandOnly: boolean;
  readonly answer: AnswerProgress;
  /**
   * How long upstream waits for this request: the days from when it was sent to its own due date, not
   * the usual number for the place, which can be shorter. It is not a legal deadline. Undefined where
   * it has no due date, and then no reminder comes.
   */
  readonly reminderAfterDays: number | undefined;
  /** Upstream's name for the regulator, or null where it has none. */
  readonly regulator: string | null;
  /**
   * What somebody said that the newest answer of the company means (#523), and who: "You", a name, or
   * "Somebody". Undefined when nobody did, or the company has settled the request since. The label has both, so
   * that nobody takes it for the word of the company.
   */
  readonly said?: { readonly meaning: Meaning; readonly who: string } | undefined;
  /** Which letters only count as sent, because nobody knows whether they went (`countedAsSent`). */
  readonly counted?: Pick<CountedRequest, 'isAnswer' | 'isOnly' | 'isReminder'> | undefined;
  /** Why upstream writes nothing more to the broker. Undefined while it does. */
  readonly noLongerHandled?: NoLongerHandled | undefined;
  /**
   * What the newest reply wants. It counts only when nothing goes to the company any more: upstream notes such a
   * reply then, writes no answer, and leaves the state as it was.
   */
  readonly wants?: Wants | undefined;
}

/** Each stage of the reminder asks for what decides the list, so that a caller cannot forget it. */
export type ReminderFacts =
  | {
      readonly reminder: Exclude<
        ReminderProgress,
        'not_written' | 'queued' | 'sent' | 'never_went'
      >;
    }
  | {
      readonly reminder: Extract<ReminderProgress, 'not_written'>;
      /** When it is written, if somebody looks for what is due then. Until they do, it can be long over. */
      readonly dueAt: Date | undefined;
      readonly now: Date;
    }
  | {
      /**
       * The app keeps it back, whatever upstream writes (`KeptBack`). Upstream's record does not tell:
       * upstream sets reminders aside too, and notes it in the same words.
       */
      readonly reminder: 'kept_back';
      readonly keptBackBecause: KeptBackReason;
      /** Whether this is for the owner of the person, who set it aside and alone can undo it. */
      readonly isOwner: boolean;
      /** When it would have been written. */
      readonly dueAt: Date | undefined;
      readonly now: Date;
    }
  | {
      readonly reminder: Extract<ReminderProgress, 'queued'>;
      /**
       * True only if the reminder goes without the person. That is false without autopilot, and also
       * while something holds autopilot back: an answer that waits for review, or a paused person. It
       * does not count where `byHandOnly` is true, as autopilot sends nothing then.
       */
      readonly autopilotSendsIt: boolean;
      /** When it was due, which can be long ago if nobody has approved it. */
      readonly dueAt: Date | undefined;
      readonly now: Date;
    }
  | {
      readonly reminder: Extract<ReminderProgress, 'sent' | 'never_went'>;
      /**
       * When it went: upstream sets its time again on sending. For one that never went, when it was written,
       * or when the letter went again after that. Undefined where upstream has no time.
       */
      readonly remindedAt: Date | undefined;
      readonly now: Date;
    };

export type StatusInput = RequestFacts & ReminderFacts;

/** How long upstream waits after the reminder before it names the regulator. */
export const DAYS_AFTER_REMINDER = 14;
const DAY_IN_MS = 24 * 60 * 60 * 1000;

const GOES_BY_HAND = 'does not go by itself: you have to send it yourself.';
const KEPT_BACK_BY_MEANING =
  'No reminder goes to this company, because of what somebody here said that an answer of theirs means. You can change that beside their last answer.';
const KEPT_BACK: Readonly<Record<KeptBackReason, string>> = {
  'left-out': 'You set the reminder aside. None goes to this company until you undo that.',
  unclear:
    'We cannot tell any more whether you set the reminder aside. So none goes to this company until you say that it may.',
  said: KEPT_BACK_BY_MEANING,
};
const KEPT_BACK_FOR_OTHERS: Readonly<Record<KeptBackReason, string>> = {
  'left-out': 'The reminder was set aside. Only the owner of these requests can undo that.',
  unclear:
    'We cannot tell any more whether the reminder was set aside. So none goes to this company until the owner of these requests says that it may.',
  said: KEPT_BACK_BY_MEANING,
};
const COMES_NEXT_TIME = 'A reminder is written the next time Unlisted looks for what is due.';
const ONLY_OPTED_OUT = 'So far they say only that you are opted out.';

const ASKED = 'The company asked for something, and';
const REFUSED = 'The company refused, and';
const NO_ANSWER: Readonly<Record<Exclude<AnswerProgress, 'sent'>, string>> = {
  not_sent: 'no answer went from here.',
  set_aside: 'no answer went from here.',
  unknown: 'we cannot tell whether an answer went.',
  queued: 'the answer that is written does not go.',
};

const NOT_ON_THE_LIST =
  'The removal tool took this company off its list and sends it nothing more. You can still write to them yourself.';
/** What a request says for which nobody has to do anything more, although it has no result. */
const NOTHING_TO_DO: Readonly<Record<NoLongerHandled, readonly [label: string, note: string]>> = {
  'left-out': ['Left out', 'This company is left out, so nobody has to fill in its form.'],
  'off-the-list': ['No longer on the list of companies', NOT_ON_THE_LIST],
  'not-covered': [
    'No checked way to reach them',
    'The removal tool has no checked way to reach this company for this place or at the address that it gave, and sends it nothing more. You can still write to them yourself.',
  ],
};

export function mapStatus(input: StatusInput): StatusView {
  return saidBySomebody(input) ?? withNothingToDo(input) ?? mapByState(input);
}

/** No bucket for what the person has to do may hold something that upstream never sends. */
function withNothingToDo(input: StatusInput): StatusView | undefined {
  const { answer, hasFormSheet, noLongerHandled, upstreamState: state } = input;
  const via = hasFormSheet ? 'form' : 'email';
  const why = whyNothingToDo({ state, via, answer }, noLongerHandled);
  if (why === undefined) return undefined;
  const [label, note] = NOTHING_TO_DO[why];
  if (why !== 'not-covered') return mapped('closed', label, note);
  // They had their time all the same. So the offer to complain stays, and so does what they asked for.
  const next = hasTheLetter(input.upstreamState) ? complaint(input) : undefined;
  return next === undefined
    ? mapped('closed', label, joined(askedInVain(input), whyNoComplaint(input), note))
    : mapped('needs_escalation', noResult(input), joined(askedInVain(input), next, note));
}

/** What the company asked for, as far as no answer to it goes. */
function askedInVain(input: StatusInput): string | undefined {
  const { answer, noLongerHandled, said, upstreamState, wants } = input;
  const isGone = noLongerHandled === 'not-covered' || noLongerHandled === 'off-the-list';
  if (!isGone || answer === 'sent') return undefined;
  if (said?.meaning === 'details') {
    return `${said.who} said: they want an ID or more details. ${capital(NO_ANSWER[answer])}`;
  }
  if (upstreamState === 'answered') return `${ASKED} ${NO_ANSWER[answer]}`;
  if (wants === undefined || !hasTheLetter(upstreamState)) return undefined;
  return `${wants === 'refused' ? REFUSED : ASKED} ${NO_ANSWER[answer]}`;
}

/** Why there is no offer to complain where the letter only counts as sent. */
const whyNoComplaint = (input: StatusInput): string | undefined =>
  isAllCounted(input) && isTimeToComplain(input) ? reminderGone(input) : noComplaintYet(input);

/** What somebody here said, in their name. It is never given as the word of the company. */
function saidBySomebody(input: StatusInput): StatusView | undefined {
  const { answer, noLongerHandled, regulator, said } = input;
  // An answer that still waits is for the person to decide about, whatever was said since. One that never goes
  // is not.
  const isToDecide = answer === 'queued' && noLongerHandled !== 'not-covered';
  if (said === undefined || isToDecide) return undefined;
  const { meaning, who } = said;
  switch (meaning) {
    case 'deleted':
      return mapped('they_say_resolved', `${who} said: they say it is deleted`);
    case 'nothing':
      return mapped('they_say_resolved', `${who} said: they say they have nothing`);
    case 'refused':
      return mapped(
        'needs_escalation',
        `${who} said: they refuse`,
        regulator === null
          ? 'We have no regulator to name for this place.'
          : `You can complain to ${regulator}.`,
      );
    // The request goes on, and the answer that declines is a letter like any other.
    case 'details':
      return undefined;
  }
}

function mapByState(input: StatusInput): StatusView {
  switch (input.upstreamState) {
    case 'draft':
      return input.hasFormSheet
        ? mapped('needs_you', 'Form needed')
        : mapped(
            'needs_you',
            'Draft ready',
            input.byHandOnly ? `This letter ${GOES_BY_HAND}` : undefined,
          );
    case 'form':
      // With an answer that goes to a broker that the person skipped. Its form is over (`whyNothingToDo`).
      return input.noLongerHandled === 'left-out' && input.answer === 'queued'
        ? answerDrafted(input)
        : mapped('needs_you', 'Form needed');
    case 'form_blocked':
      return mapped('needs_you', 'Form problem: try again, or find a different way');
    case 'form_followup':
      return answerDrafted(input);
    case 'answered':
      return answered(input);
    case 'sent':
    case 'acknowledged':
      return (
        movedByReminder(input) ??
        mapped(
          'waiting_on_broker',
          waitingLabel(input),
          joined(askedInVain(input), whatComesNext(input), noComplaintYet(input)),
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
      return mapped('needs_escalation', 'Refused twice', noticeByHand(input));
    case 'id_wall':
      return mapped('needs_escalation', 'Their only form demands ID');
    case 'bounced':
      return mapped('closed', 'Your letter could not be delivered');
    default:
      return { kind: 'unmapped', upstreamState: input.upstreamState };
  }
}

function waitingLabel({ counted, hasFormSheet }: StatusInput): string {
  if (hasFormSheet) return 'Form submitted and waiting';
  return counted?.isOnly === true ? 'Counted as sent, and waiting' : 'Sent and waiting';
}

/**
 * Only the person's own phone company was asked for no more than an opt-out. Upstream also settles a
 * request made through a form, although the form asked for deletion too. An answer that still waits
 * goes with the next send all the same, so the person has to see it first.
 */
function optedOut(input: StatusInput): StatusView {
  if (input.answer === 'queued') return answerDrafted(input, ONLY_OPTED_OUT);
  if (input.ownPhoneCompany) return mapped('they_say_resolved', 'They say you are opted out');
  const label = 'They say you are opted out. Deletion not confirmed';
  if (input.hasFormSheet) return mapped('they_say_resolved', label);
  return (
    movedByReminder(input, ONLY_OPTED_OUT) ??
    mapped('waiting_on_broker', label, whatComesNext(input))
  );
}

/**
 * After a second refusal, what waits is the final notice. If an answer or a reminder waits, it could
 * be that one, so this says nothing.
 */
function noticeByHand(input: StatusInput): string | undefined {
  const another = input.answer === 'queued' || input.reminder === 'queued';
  return input.byHandOnly && !another
    ? `A final notice is written. This one ${GOES_BY_HAND}`
    : undefined;
}

/** `known` is what the label does not say about the broker. */
function answerDrafted(input: StatusInput, known?: string): StatusView {
  const byHand =
    input.answer === 'queued' && input.byHandOnly ? `This answer ${GOES_BY_HAND}` : undefined;
  return mapped('needs_you', 'Answer drafted', joined(known, byHand));
}

/** Upstream says `answered` as soon as it writes the answer, and leaves it so if none goes. */
function answered(input: StatusInput): StatusView {
  switch (input.answer) {
    case 'queued':
      return answerDrafted(input);
    case 'sent':
      return (
        movedByReminder(input) ??
        mapped(
          'waiting_on_broker',
          input.counted?.isAnswer === true
            ? 'Answer counted as sent, and waiting'
            : 'Answer sent and waiting',
          whatComesNext(input),
        )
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
        joined(
          `${ASKED} ${NO_ANSWER.not_sent}`,
          input.noLongerHandled === 'off-the-list' ? NOT_ON_THE_LIST : undefined,
          besideTheAnswer(input),
        ),
      );
    case 'unknown':
      return mapped(
        'needs_you',
        'Answer may not have gone',
        joined(`${ASKED} ${NO_ANSWER.unknown}`, besideTheAnswer(input)),
      );
  }
}

/** What else the person should know of a request that is theirs because of its answer. */
function besideTheAnswer(input: StatusInput): string | undefined {
  return input.reminder === 'queued'
    ? joined(reminderWaits(input), complaint(input))
    : complaint(input);
}

/**
 * The reminder takes a waiting request to another list when it needs the person, and when it
 * brought no result. `known` keeps what the label it replaces said about the broker.
 */
function movedByReminder(input: StatusInput, known?: string): StatusView | undefined {
  if (input.reminder === 'queued' && (input.byHandOnly || !input.autopilotSendsIt)) {
    return mapped(
      'needs_you',
      'Reminder ready',
      joined(known, reminderWaits(input), complaint(input), noComplaintYet(input)),
    );
  }
  const next = complaint(input);
  return next === undefined
    ? undefined
    : mapped('needs_escalation', noResult(input), joined(known, next));
}

function noResult({ counted, reminder }: StatusInput): string {
  if (reminder !== 'sent') return 'No result, and no reminder went';
  return counted?.isReminder === true ? 'No result so far' : 'No result after the reminder';
}

/**
 * Who to complain to once the days after the reminder are over. As upstream does, this counts whole
 * days of 24 hours from the sending, whatever the broker wrote in between, and names nobody where
 * the place has no regulator or an answer still waits to go. For a reminder that never went, upstream
 * says that the broker was reminded, so these are never its words. Without any reminder it says nothing: the
 * days count from when one was due, whether it is kept back, not written yet, or waits for approval.
 */
function complaint(input: StatusInput): string | undefined {
  if (input.counted?.isOnly === true || !isTimeToComplain(input)) return;
  const days = String(DAYS_AFTER_REMINDER);
  const what =
    input.reminder !== 'sent'
      ? 'No reminder went to this company.'
      : input.counted?.isReminder === true
        ? `${REMINDER_COUNTS} That was more than ${days} days ago.`
        : `The reminder went more than ${days} days ago.`;
  const named = `${what} You can complain to ${input.regulator}.`;
  return input.reminder === 'not_written' && input.noLongerHandled !== 'not-covered'
    ? `${named} ${COMES_NEXT_TIME}`
    : named;
}

/**
 * Why nobody is named to complain to where somebody would be: a company that may never have got a letter did
 * not fail to answer. What the person does by themselves is up to them. Where the reminder only counts as well,
 * `whatComesNext` says what is left.
 */
const noComplaintYet = (input: StatusInput): string | undefined =>
  input.counted?.isOnly === true && !isAllCounted(input) && isTimeToComplain(input)
    ? 'Unlisted offers no complaint yet, because nobody knows whether anything went to this company.'
    : undefined;

function isTimeToComplain(input: StatusInput): boolean {
  if (!hasDays(input) || input.regulator === null || input.answer === 'queued') return false;
  // Without a readable date this is NaN, which is never more than the 14 days.
  const waited = input.now.getTime() - (startOf(input)?.getTime() ?? Number.NaN);
  return waited > DAYS_AFTER_REMINDER * DAY_IN_MS;
}

type WithDays = Extract<StatusInput, { readonly now: Date }>;
type Written = Extract<WithDays, { readonly remindedAt: Date | undefined }>;
const hasDays = (input: StatusInput): input is WithDays =>
  input.reminder !== 'none' && input.reminder !== 'no_further' && input.reminder !== 'unknown';
const isWritten = (input: WithDays): input is Written =>
  input.reminder === 'sent' || input.reminder === 'never_went';
const startOf = (input: WithDays): Date | undefined =>
  isWritten(input) ? input.remindedAt : input.dueAt;

function reminderWaits(input: Extract<StatusInput, { reminder: 'queued' }>): string {
  if (input.byHandOnly) {
    return `A reminder is written. This one ${GOES_BY_HAND}`;
  }
  const waits = 'A reminder is written and waits to be sent.';
  return input.autopilotSendsIt ? waits : `${waits} You have to approve it first.`;
}

function whatComesNext(input: StatusInput): string {
  switch (input.reminder) {
    case 'not_written':
      if (input.dueAt !== undefined && input.now > input.dueAt) {
        return `The time before a reminder is over. ${COMES_NEXT_TIME}`;
      }
      return input.reminderAfterDays === undefined
        ? 'We wait before a reminder.'
        : `We wait ${String(input.reminderAfterDays)} days before a reminder.`;
    case 'kept_back':
      return (input.isOwner ? KEPT_BACK : KEPT_BACK_FOR_OTHERS)[input.keptBackBecause];
    case 'queued':
      return reminderWaits(input);
    case 'sent':
      return input.regulator === null
        ? `${reminderGone(input)} We have no regulator to name for this place.`
        : input.counted?.isOnly === true
          ? reminderGone(input)
          : `${reminderGone(input)} We wait ${String(DAYS_AFTER_REMINDER)} days after it for a result, then tell you who to complain to: ${input.regulator}.`;
    case 'never_went':
    case 'none':
      return 'No reminder will go to this company.';
    case 'no_further':
      return 'No further reminder will go to this company.';
    case 'unknown':
      return 'We cannot tell whether a reminder went.';
  }
}

const REMINDER_COUNTS = 'The reminder counts as sent, and nobody knows whether it went.';
/** The first letter and the one reminder that there is only count as sent. */
const isAllCounted = ({ counted, reminder }: StatusInput): boolean =>
  reminder === 'sent' && counted?.isOnly === true && counted.isReminder === true;

function reminderGone(input: StatusInput): string {
  if (isAllCounted(input)) {
    const left = isTimeToComplain(input) ? ', but you can still complain by yourself' : '';
    return `The first letter and the reminder only count as sent. Unlisted writes no other reminder${left}.`;
  }
  return input.counted?.isReminder === true ? REMINDER_COUNTS : 'The reminder has gone.';
}

const capital = (words: string): string => `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;

/** Undefined when there is nothing to say. */
function joined(...sentences: readonly (string | undefined)[]): string | undefined {
  const said = sentences.filter((sentence) => sentence !== undefined);
  return said.length === 0 ? undefined : said.join(' ');
}

function mapped(bucket: Bucket, label: string, note?: string): StatusView {
  return { kind: 'mapped', bucket, label, ...(note === undefined ? {} : { note }) };
}
