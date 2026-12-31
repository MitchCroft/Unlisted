import { describe, expect, it } from 'vitest';
import { readHistoryLine } from './history-line.js';

describe('[timeline] a line of the history', () => {
  const plain = { day: '2026-12-29', replyKind: undefined, isForm: false };

  it('is its day and what upstream wrote', () => {
    const text = 'Sent. They have until 2027-01-28.';
    expect(readHistoryLine(`2026-12-29  ${text}`)).toEqual({ ...plain, text });
  });

  it('says when a reply was read, and when a form was submitted', () => {
    expect(readHistoryLine('2026-12-29  Reply: wants_id.')).toEqual({
      ...plain,
      text: 'Reply: wants_id.',
      replyKind: 'wants_id',
    });
    for (const text of ['Form submitted. A date.', 'Reminder form submitted. A date.']) {
      expect(readHistoryLine(`2026-12-29  ${text}`)).toEqual({ ...plain, text, isForm: true });
    }
  });

  it.each([
    'no day here',
    '',
    '29.12.2026  Another way to write a day',
    '2026-12-29 One space only',
  ])('is shown as it is when it begins with no day: %s', (line) => {
    expect(readHistoryLine(line)).toEqual({
      day: undefined,
      text: line,
      replyKind: undefined,
      isForm: false,
    });
  });

  it('does not take what a company wrote for a reply', () => {
    for (const text of ['Their reference: Reply: done.', 'Reply: done. And more.']) {
      expect(readHistoryLine(`2026-12-29  ${text}`)).toEqual({ ...plain, text });
    }
  });
});
