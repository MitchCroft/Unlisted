/** What the app does with a line of a request's history. */
export interface HistoryLine {
  /** Such as `2026-12-29`. Undefined when the line does not begin with a day. */
  readonly day: string | undefined;
  /** The line without its day, as upstream wrote it. */
  readonly text: string;
  /** The line says that a reply was read, and what upstream took it to mean. */
  readonly replyKind: string | undefined;
  /** The line says that the person submitted a form. */
  readonly isForm: boolean;
  /** The line says that the form of the company demands an identity document. */
  readonly isIdDemandOfForm: boolean;
  /** The line has the company's own number for the request, which comes from what the company wrote. */
  readonly hasTheirNumber: boolean;
  /**
   * The line says that a letter about this problem with the form went. Upstream does not take the same one a
   * second time for the request.
   */
  readonly toldThem: 'broken' | 'asks-for-more' | undefined;
  /** The line says that the reminder was written and waits, or that it was set aside. */
  readonly reminder: 'written' | 'set-aside' | undefined;
}

const LINE = /^(\d{4}-\d{2}-\d{2}) {2}(.*)$/s;
/** Upstream writes this line for each reply that it reads, and nothing else in it. */
const REPLY = /^Reply: (\w+)\.$/;
const FORM = /^(?:Form|Reminder form) submitted\. /;
const THEIR_NUMBER = /^Their reference\b/;
const FORM_DEMANDS_ID = 'Their form demands an identity document.';
const TOLD_THEM: ReadonlyMap<string, HistoryLine['toldThem']> = new Map([
  ['Answer form broken sent.', 'broken'],
  ['Answer form details sent.', 'asks-for-more'],
]);
const REMINDER: ReadonlyMap<string, HistoryLine['reminder']> = new Map([
  ['Reminder written.', 'written'],
  ['Reminder set aside, not sent.', 'set-aside'],
]);

export function readHistoryLine(line: string): HistoryLine {
  const [, day, text = line] = LINE.exec(line) ?? [];
  return {
    day,
    text,
    replyKind: REPLY.exec(text)?.[1],
    isForm: FORM.test(text),
    isIdDemandOfForm: text === FORM_DEMANDS_ID,
    hasTheirNumber: THEIR_NUMBER.test(text),
    toldThem: TOLD_THEM.get(text),
    reminder: REMINDER.get(text),
  };
}
