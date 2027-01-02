import { mapStatus, type ReminderFacts, type StatusView } from '../status/status-mapping.js';
import type { AccountId } from '../ids.js';
import { isRequestOpen } from '../replies/say-meaning.js';
import type { CountedAsSent } from './counted-as-sent.js';
import { meaningOf, whyKeptBack, type KeptBack, type KeptBackReminder } from './kept-back.js';
import type { RequestSummary } from './request.js';

/** What a status depends on besides the request. */
export interface StatusContext {
  readonly now: Date;
  /** Upstream's name for the regulator of the law that a request cites, or null where it has none. */
  readonly regulatorOf: (law: string) => string | null;
  /** Whether a reminder goes without the person. See `ReminderFacts`. */
  readonly autopilotSendsIt: boolean;
  /** The reminders of this person that do not go. */
  readonly keptBack: KeptBack;
  /** Whether the owner of the person asks. Others get told who can undo that a reminder was set aside. */
  readonly isOwner: boolean;
  /** How the page calls whoever said what an answer means: "You", or a name. Left out, it is "Somebody". */
  readonly nameOf?: (account: AccountId | undefined) => string;
  /** The requests with a letter of which nobody knows whether it went. */
  readonly counted: CountedAsSent['requests'];
}

/**
 * The status of a stored request at this moment. It is never stored: 14 days after a reminder it
 * changes although nothing happened (docs/architecture/decisions, 0011).
 */
export function statusOf(request: RequestSummary, context: StatusContext): StatusView {
  const { now, regulatorOf, autopilotSendsIt, isOwner } = context;
  const { answer, dueAt, state } = request;
  const why = keptBackFor(request, context);
  const reminder: ReminderFacts =
    why === undefined
      ? { reminder: request.reminder, remindedAt: request.remindedAt, dueAt, autopilotSendsIt, now }
      : { reminder: 'kept_back', keptBackBecause: why.reason, isOwner, dueAt, now };
  // A reminder that nobody gets to see asks nobody to send it by hand.
  const isHiddenOnly = why !== undefined && request.reminder === 'queued' && answer !== 'queued';
  const said = isRequestOpen(request) ? meaningOf(context.keptBack, request.ref) : undefined;
  return mapStatus({
    ...reminder,
    ...(said && {
      said: { meaning: said.meaning, who: context.nameOf?.(said.by) ?? 'Somebody' },
    }),
    upstreamState: state,
    hasFormSheet: request.via === 'form',
    ownPhoneCompany: request.ownPhoneCompany,
    byHandOnly: request.byHandOnly && !isHiddenOnly,
    answer,
    counted: context.counted.get(request.ref),
    reminderAfterDays: request.reminderAfterDays,
    regulator: request.law === undefined ? null : regulatorOf(request.law),
  });
}

/** The states in which upstream writes a reminder that goes by mail, or leaves one waiting. */
const CAN_BE_REMINDED: readonly string[] = ['sent', 'acknowledged', 'answered', 'suppressed'];

/** Whether upstream writes a reminder for this request now, if it is asked to. */
export const isReminderDue = (
  { dueAt, reminder, state }: Pick<RequestSummary, 'dueAt' | 'reminder' | 'state'>,
  now: Date,
): boolean =>
  CAN_BE_REMINDED.includes(state) &&
  reminder === 'not_written' &&
  dueAt !== undefined &&
  dueAt.getTime() <= now.getTime();

/**
 * Why the reminder of this request does not go, when that decides anything: undefined also where it went
 * already, or where upstream writes none.
 */
export const keptBackFor = (
  { ref, reminder, state }: Pick<RequestSummary, 'ref' | 'reminder' | 'state'>,
  { keptBack }: Pick<StatusContext, 'keptBack'>,
): KeptBackReminder | undefined =>
  CAN_BE_REMINDED.includes(state) && (reminder === 'not_written' || reminder === 'queued')
    ? whyKeptBack(keptBack, ref)
    : undefined;
