import { describe, expect, it } from 'vitest';
import { asPersonId } from '../ids.js';
import { EVENT_SEVERITY, newEvent } from './events.js';

describe('newEvent', () => {
  it('uses the default severity for the kind (Notifications, Events)', () => {
    const event = newEvent(
      'credentials_failed',
      asPersonId('p1'),
      new Date('2026-12-29T00:00:00Z'),
    );
    expect(event.severity).toBe('critical');
  });

  it('defines the nine event kinds from the design', () => {
    expect(Object.keys(EVENT_SEVERITY).sort()).toEqual(
      [
        'action_needed',
        'batch_sent',
        'credentials_failed',
        'final_notice_due',
        'job_failed',
        'letters_ready',
        'reply_received',
        'request_overdue',
        'weekly_digest',
      ].sort(),
    );
  });
});
