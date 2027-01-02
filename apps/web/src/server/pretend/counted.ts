import type { RequestAnswer, SentLine, TimelineEntry } from '@unlisted/core';
import { day, mapped, refOf, waitingLetter, type PersonWorld } from './world.js';

const COUNTED = 'Counted as sent, and waiting';

/**
 * After a crash, letters that nobody could tell about count as sent: the one to company 10, and the letter and the
 * reminder to company 11. The letter to company 6 counts too, and waits once more.
 */
export function countSomeAsSent(of: PersonWorld): void {
  const line = (at: number): SentLine => {
    const { company, subject, text, to } = waitingLetter(at);
    const about = {
      ref: refOf(at),
      company,
      at: day(at),
      kind: 'first-letter',
      how: 'mail',
    } as const;
    return { ...about, to, subject, text, countedAsSent: true };
  };
  const reminder = {
    ...waitingLetter(11, { kind: 'reminder', text: 'Please answer my request.\n\nZoe Example' }),
    countedAsSent: true,
  } as const;
  const letters = [
    ...of.sent.filter(({ ref }) => ref !== refOf(6)),
    ...[line(6), line(10), line(11)],
    { ...line(11), kind: 'reminder', at: day(23), text: reminder.text } as const,
  ];
  of.sent = letters.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const counted = (entry: TimelineEntry): TimelineEntry =>
    entry.kind === 'letter'
      ? { ...entry, letter: { ...entry.letter, countedAsSent: true } }
      : entry;
  of.requests = of.requests.map((request): RequestAnswer => {
    const timeline = request.timeline.map(counted);
    const first = { ...request, timeline, countedAsSent: true } as const;
    switch (request.ref) {
      case refOf(6):
        return {
          ...first,
          waiting: first.waiting.map((letter) => ({
            ...letter,
            wentAlready: { at: day(6), countedAsSent: true },
          })),
        };
      case refOf(10):
        return {
          ...first,
          status: mapped('waiting_on_broker', COUNTED, 'We wait 30 days before a reminder.'),
        };
      case refOf(11):
        return {
          ...first,
          timeline: [...timeline, { kind: 'letter', at: day(23), letter: reminder }],
          status: mapped(
            'waiting_on_broker',
            COUNTED,
            'The reminder counts as sent, and nobody knows whether it went. Unlisted offers no complaint yet, because nobody knows whether anything went to this company.',
          ),
          reminderCountedAsSent: true,
          next: undefined,
        };
      default:
        return request;
    }
  });
  of.letters = of.letters.map((letter) =>
    letter.ref === refOf(6)
      ? { ...letter, wentAlready: { at: day(6), countedAsSent: true } }
      : letter,
  );
}
