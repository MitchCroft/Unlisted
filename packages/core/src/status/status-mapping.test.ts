import { describe, expect, it } from 'vitest';
import { mapStatus, type StatusInput } from './status-mapping.js';

const base: StatusInput = { upstreamState: 'sent', answerQueued: false, hasFormSheet: false };

describe('[status-mapping] mapStatus', () => {
  it.each([
    ['draft', false, 'needs_you', 'Draft ready'],
    ['draft', true, 'needs_you', 'Form needed'],
    ['form', false, 'needs_you', 'Form needed'],
    ['sent', false, 'waiting_on_broker', 'Sent and waiting'],
    ['acknowledged', false, 'waiting_on_broker', 'Sent and waiting'],
    ['done', false, 'they_say_resolved', 'They say deleted'],
    ['no_record', false, 'they_say_resolved', 'They hold nothing'],
    ['refused', false, 'needs_escalation', 'Refused twice'],
    ['bounced', false, 'closed', 'Address dead'],
  ] as const)(
    'maps %s (form sheet: %s) to %s / %s',
    (upstreamState, hasFormSheet, bucket, label) => {
      expect(mapStatus({ ...base, upstreamState, hasFormSheet })).toEqual({
        kind: 'mapped',
        bucket,
        label,
      });
    },
  );

  it('treats an answered request as needing the user only while the answer is unsent', () => {
    expect(mapStatus({ ...base, upstreamState: 'answered', answerQueued: true })).toEqual({
      kind: 'mapped',
      bucket: 'needs_you',
      label: 'Answer drafted',
    });
    expect(mapStatus({ ...base, upstreamState: 'answered', answerQueued: false })).toEqual({
      kind: 'mapped',
      bucket: 'waiting_on_broker',
      label: 'Sent and waiting',
    });
  });

  it.each(['suppressed', 'form_blocked', 'form_followup', 'id_wall', 'something_new'])(
    'reports %s as unmapped until the design places it',
    (upstreamState) => {
      expect(mapStatus({ ...base, upstreamState })).toEqual({ kind: 'unmapped', upstreamState });
    },
  );
});
