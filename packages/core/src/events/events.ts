import type { PersonId } from '../ids.js';

export type EventSeverity = 'info' | 'warning' | 'critical';

/** Event kinds and their default severities, from docs/design.md (Notifications, Events). */
export const EVENT_SEVERITY = {
  letters_ready: 'info',
  action_needed: 'warning',
  reply_received: 'info',
  request_overdue: 'info',
  batch_sent: 'info',
  final_notice_due: 'warning',
  credentials_failed: 'critical',
  job_failed: 'warning',
  weekly_digest: 'info',
} as const satisfies Record<string, EventSeverity>;

export type EventKind = keyof typeof EVENT_SEVERITY;

export interface AppEvent {
  readonly kind: EventKind;
  readonly severity: EventSeverity;
  readonly personId: PersonId;
  readonly occurredAt: Date;
  /** Non-secret details. Never letter text, reply text or credentials. */
  readonly payload: Readonly<Record<string, string | number | boolean>>;
}

export function newEvent(
  kind: EventKind,
  personId: PersonId,
  occurredAt: Date,
  payload: AppEvent['payload'] = {},
): AppEvent {
  return { kind, severity: EVENT_SEVERITY[kind], personId, occurredAt, payload };
}
