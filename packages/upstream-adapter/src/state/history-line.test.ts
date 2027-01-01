import { describe, expect, it } from 'vitest';
import { readHistoryLine } from './history-line.js';

describe('[timeline] a line of the history', () => {
  const plain = {
    ...{ day: '2026-12-29', replyKind: undefined, isForm: false },
    ...{ isIdDemandOfForm: false, hasTheirNumber: false },
  };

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

  it('says that somebody noted the demand of a form for an identity document', () => {
    const text = 'Their form demands an identity document.';
    expect(readHistoryLine(`2026-12-29  ${text}`)).toEqual({
      ...{ ...plain, text, isIdDemandOfForm: true },
    });
    expect(readHistoryLine(`2026-12-29  ${text} And more.`).isIdDemandOfForm).toBe(false);
  });

  it.each([
    ['Answer form broken sent.', 'broken'],
    ['Answer form details sent.', 'asks-for-more'],
    ['Answer form broken set aside, not sent.', undefined],
    ['Form or verification link broken.', undefined],
    ['Answer wants id sent.', undefined],
  ])('says what the company was told about its form: %s', (text, toldThem) => {
    expect(readHistoryLine(`2026-12-29  ${text}`)).toEqual({ ...plain, text, toldThem });
  });

  it.each([
    ['Reminder written.', 'written'],
    ['Reminder set aside, not sent.', 'set-aside'],
    ['Reminder sent.', undefined],
    ['Reminder placed on your forms page.', undefined],
    ['Answer wants id set aside, not sent.', undefined],
  ])('says what became of a reminder that did not go: %s', (text, reminder) => {
    expect(readHistoryLine(`2026-12-29  ${text}`)).toEqual({ ...plain, text, reminder });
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
      isIdDemandOfForm: false,
      hasTheirNumber: false,
    });
  });

  it('says that it has the number that the company gave', () => {
    for (const text of ['Their reference: PRV-7.', 'Their reference, given by hand: PRV-7.']) {
      expect(readHistoryLine(`2026-12-29  ${text}`)).toEqual({
        ...{ ...plain, text, hasTheirNumber: true },
      });
    }
  });

  it('does not take what a company wrote for a reply', () => {
    for (const [text, hasTheirNumber] of [
      ['Their reference: Reply: done.', true],
      ['Reply: done. And more.', false],
    ] as const) {
      expect(readHistoryLine(`2026-12-29  ${text}`)).toEqual({ ...plain, text, hasTheirNumber });
    }
  });
});
