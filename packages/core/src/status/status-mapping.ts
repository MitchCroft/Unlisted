/**
 * Maps upstream request states to the dashboard buckets (docs/design.md, Status model, State
 * mapping). The app says "they say" for broker claims and never "deleted" on its own authority.
 */
export type Bucket =
  'needs_you' | 'waiting_on_broker' | 'they_say_resolved' | 'needs_escalation' | 'closed';

export type StatusView =
  | { readonly kind: 'mapped'; readonly bucket: Bucket; readonly label: string }
  /** A state the design has not yet placed (suppressed, form_blocked, form_followup, id_wall). */
  | { readonly kind: 'unmapped'; readonly upstreamState: string };

export interface StatusInput {
  readonly upstreamState: string;
  /** True when a queued answer for this request has not been sent. Needed for `answered`. */
  readonly answerQueued: boolean;
  /** True when the request has a form sheet rather than being an email-only draft. */
  readonly hasFormSheet: boolean;
}

export function mapStatus(input: StatusInput): StatusView {
  switch (input.upstreamState) {
    case 'draft':
      return input.hasFormSheet
        ? mapped('needs_you', 'Form needed')
        : mapped('needs_you', 'Draft ready');
    case 'form':
      return mapped('needs_you', 'Form needed');
    case 'answered':
      return input.answerQueued
        ? mapped('needs_you', 'Answer drafted')
        : mapped('waiting_on_broker', 'Sent and waiting');
    case 'sent':
    case 'acknowledged':
      return mapped('waiting_on_broker', 'Sent and waiting');
    case 'done':
      return mapped('they_say_resolved', 'They say deleted');
    case 'no_record':
      return mapped('they_say_resolved', 'They hold nothing');
    case 'refused':
      return mapped('needs_escalation', 'Refused twice');
    case 'bounced':
      return mapped('closed', 'Address dead');
    default:
      return { kind: 'unmapped', upstreamState: input.upstreamState };
  }
}

function mapped(bucket: Bucket, label: string): StatusView {
  return { kind: 'mapped', bucket, label };
}
