import type { EventKind } from '../events/events.js';

/**
 * The words of messages that leave the app, for one and for several of the same kind. They say what kind
 * of thing waits. No text here may take in anything but a number: a message passes through servers of
 * others, and stays on the lock screen of a phone.
 */
const WORDS: Readonly<Record<EventKind, readonly [one: string, many?: (n: string) => string]>> = {
  letters_ready: ['A letter is ready to check.', (n) => `${n} letters are ready to check.`],
  action_needed: [
    'A company needs something from you.',
    (n) => `${n} companies need something from you.`,
  ],
  reminder_ready: ['A reminder is ready to check.', (n) => `${n} reminders are ready to check.`],
  reply_received: [
    'A reply came, and it needs nothing from you.',
    (n) => `${n} replies came, and they need nothing from you.`,
  ],
  request_overdue: [
    'A company did not answer in time.',
    (n) => `${n} companies did not answer in time.`,
  ],
  batch_sent: ['Your letter has gone.', (n) => `Your ${n} letters have gone.`],
  final_notice_due: ['A company refused twice.', (n) => `${n} companies refused twice.`],
  credentials_failed: ['The mailbox needs attention.'],
  job_failed: ['Unlisted could not finish its work.'],
  work_on_hold: ['The work for somebody is on hold.'],
  weekly_digest: ['Your week in Unlisted is ready.'],
};

/** What a message outside says about an event that is about so many requests. */
export function outsideText(kind: EventKind, requests: number): string {
  const [one, many] = WORDS[kind];
  return many === undefined || requests < 2 ? one : many(String(requests));
}

export const TEST_TEXT = 'This is a test from Unlisted.';
