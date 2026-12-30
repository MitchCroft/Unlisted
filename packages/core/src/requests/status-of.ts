import { mapStatus, type StatusView } from '../status/status-mapping.js';
import type { RequestSummary } from './request.js';

/** What a status depends on besides the request. */
export interface StatusContext {
  readonly now: Date;
  /** Upstream's name for the regulator of the law that a request cites, or null where it has none. */
  readonly regulatorOf: (law: string) => string | null;
  /** Whether a reminder goes without the person. See `ReminderFacts`. */
  readonly autopilotSendsIt: boolean;
}

/**
 * The status of a stored request at this moment. It is never stored: 14 days after a reminder it
 * changes although nothing happened (docs/architecture/decisions, 0011).
 */
export function statusOf(
  request: RequestSummary,
  { now, regulatorOf, autopilotSendsIt }: StatusContext,
): StatusView {
  return mapStatus({
    upstreamState: request.state,
    hasFormSheet: request.via === 'form',
    ownPhoneCompany: request.ownPhoneCompany,
    byHandOnly: request.byHandOnly,
    answer: request.answer,
    reminder: request.reminder,
    reminderAfterDays: request.reminderAfterDays,
    remindedAt: request.remindedAt,
    regulator: request.law === undefined ? null : regulatorOf(request.law),
    autopilotSendsIt,
    now,
  });
}
