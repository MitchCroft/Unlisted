import { asRequestRef, type UpstreamRecord, type WaitingLetter } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { outcomes } from './send-outcome.js';

const ref = asRequestRef('req-00000001');
const letter = (followUp?: string): WaitingLetter => ({
  ref,
  kind: followUp === undefined ? 'first-letter' : 'answer',
  ...(followUp === undefined ? {} : { followUp }),
  brokerName: 'Alpha Synthetic',
  to: 'privacy@alpha.example.org',
  subject: 'S',
  text: 'T',
  byHandOnly: false,
});

/** The fates of these letters, by the lines that the history of their request got. */
function fates(letters: readonly WaitingLetter[], lines: readonly string[]): unknown[] {
  const record = (log: readonly string[]): UpstreamRecord => ({
    fingerprint: 'a',
    requests: [
      {
        ref,
        brokerKey: 'alpha',
        brokerName: 'Alpha Synthetic',
        state: 'sent',
        ownPhoneCompany: false,
        via: 'email',
        answer: 'unknown',
        reminder: 'unknown',
        sendRefused: false,
        log,
      },
    ],
    waiting: [],
    mailRead: [],
  });
  const old = '2026-12-28  Sent. They have until 2027-01-27.';
  const added = lines.map((line) => `2026-12-29  ${line}`);
  return outcomes(letters, record([old]), record([old, ...added])).map(({ fate }) => fate);
}

describe('[failure-contract] what became of the letters of one request', () => {
  const three = [letter('answer-wants_id'), letter('final-notice'), letter('reminder-2')];

  it('is told by the new lines of its history, in order', () => {
    expect(
      fates(three, [
        'Your mail server refused this email: Final notice sent.',
        'Final notice sent.',
        'Bounced: privacy@alpha.example.org does not exist.',
      ]),
    ).toEqual(['refused', 'sent', 'bounced']);
    expect(fates(three, [])).toEqual([undefined, undefined, undefined]);
    expect(fates(three, ['Letter written.', 'Reply: received.'])).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('does not give a line without a name to a letter that upstream has passed', () => {
    expect(
      fates(three, ['Final notice sent.', 'Your mail server refused this email: marker']),
    ).toEqual([undefined, 'sent', 'refused']);
  });

  it('is that a first letter went, also when upstream took it for a form after a bounce', () => {
    const lines = [
      'Answer wants id set aside, not sent.',
      'Bounced: a@example.org does not exist.',
    ];
    for (const how of ['Form submitted', 'Reminder form submitted']) {
      expect(
        fates(
          [letter('answer-wants_id'), letter()],
          [...lines, `${how}. They have until 2027-01-28.`],
        ),
      ).toEqual(['bounced', 'sent']);
    }
  });

  it('is not known for a follow-up that only counts as sent along with the first letter', () => {
    expect(
      fates(
        [letter('answer-wants_id'), letter()],
        ['Sent. They have until 2027-01-28.', 'Answer wants id sent.'],
      ),
    ).toEqual([undefined, 'sent']);
  });
});
