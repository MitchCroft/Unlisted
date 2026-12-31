import { describe, expect, it } from 'vitest';
import { EVENT_SEVERITY, type EventKind } from '../events/events.js';
import { outsideText } from './words.js';

describe('[notify-privacy] the words that leave the app', () => {
  // As the approved mock-ups show them.
  it.each<[EventKind, string, string]>([
    [
      'action_needed',
      'A company needs something from you.',
      '3 companies need something from you.',
    ],
    ['reminder_ready', 'A reminder is ready to check.', '3 reminders are ready to check.'],
    ['request_overdue', 'A company did not answer in time.', '3 companies did not answer in time.'],
    ['final_notice_due', 'A company refused twice.', '3 companies refused twice.'],
    ['credentials_failed', 'The mailbox needs attention.', 'The mailbox needs attention.'],
    ['job_failed', 'Unlisted could not finish its work.', 'Unlisted could not finish its work.'],
    ['letters_ready', 'A letter is ready to check.', '3 letters are ready to check.'],
    [
      'reply_received',
      'A reply came, and it needs nothing from you.',
      '3 replies came, and they need nothing from you.',
    ],
    ['batch_sent', 'Your letter has gone.', 'Your 3 letters have gone.'],
    ['work_on_hold', 'The work for somebody is on hold.', 'The work for somebody is on hold.'],
    ['weekly_digest', 'Your week in Unlisted is ready.', 'Your week in Unlisted is ready.'],
  ])('are fixed for %s, with a number at most', (kind, one, many) => {
    expect(outsideText(kind, 1)).toBe(one);
    expect(outsideText(kind, 3)).toBe(many);
  });

  it('are there for every kind, also when nothing is known of the requests', () => {
    for (const kind of Object.keys(EVENT_SEVERITY) as EventKind[]) {
      expect(outsideText(kind, 0)).toBe(outsideText(kind, 1));
    }
  });
});
