import {
  asReplyId,
  asRequestRef,
  type KeptLetter,
  type KnownRequest,
  type ReplySummary,
  type TimelineEntry,
} from '@unlisted/core';
import { readHistoryLine } from '@unlisted/upstream-adapter';
import { describe, expect, it } from 'vitest';
import { timelineOf } from './timeline.js';

const ref = asRequestRef('req-0000000a');
const at = (day: number, time = '08:30'): Date =>
  new Date(`2026-12-${String(day).padStart(2, '0')}T${time}:00.000Z`);

const request = (log: readonly string[], more: Partial<KnownRequest> = {}): KnownRequest => ({
  ref,
  brokerKey: 'example',
  brokerName: 'Example Data',
  ownPhoneCompany: false,
  state: 'sent',
  via: 'email',
  sentAt: at(2),
  answer: 'sent',
  reminder: 'not_written',
  sendRefused: false,
  byHandOnly: false,
  log,
  ...more,
});
const letter = (more: Partial<KeptLetter> = {}): KeptLetter => ({
  ref,
  kind: 'first-letter',
  brokerName: 'Example Data',
  text: 'Please delete my data.',
  ...more,
});
const reply = (kind: string, receivedAt: Date, id = kind): ReplySummary => ({
  id: asReplyId(id),
  ref,
  receivedAt,
  kind,
  readAt: undefined,
  origin: 'mailbox',
  forOwnerOnly: false,
  content: 'kept',
});
interface Given {
  readonly log?: readonly string[];
  readonly more?: Partial<KnownRequest>;
  readonly sent?: readonly (KeptLetter | 'unreadable')[];
  readonly replies?: readonly ReplySummary[];
  readonly reminderLeftOut?: { readonly since: Date | undefined };
}
const timeline = ({
  log = [],
  more = {},
  sent = [],
  replies = [],
  reminderLeftOut,
}: Given): TimelineEntry[] =>
  timelineOf({
    ...{ request: request(log, more), sent, replies, reminderLeftOut },
    history: log.map(readHistoryLine),
    who: () => ({ is: 'you' }),
  });

/** In short: what each entry is, and its day. */
const short = (entries: readonly TimelineEntry[]): string[] =>
  entries.map((entry) => {
    const what =
      entry.kind === 'note'
        ? entry.text
        : entry.kind === 'letter'
          ? entry.letter.text
          : entry.kind === 'reply'
            ? entry.reply.kind
            : entry.kind === 'form'
              ? (entry.text ?? 'no text')
              : 'none goes';
    return `${entry.at?.slice(0, 10) ?? 'no day'} ${entry.kind}: ${what}`;
  });

describe('[status-mapping] the history of a request whose reminder somebody set aside', () => {
  const log = [
    '2026-12-02  Sent. They have until 2027-01-01.',
    '2026-12-10  Reminder written.',
    '2026-12-11  Reminder set aside, not sent.',
    '2026-12-20  Reminder written.',
    '2026-12-20  Reminder set aside, not sent.',
    '2026-12-21  Reminder written.',
    '2026-12-21  Reminder set aside, not sent.',
  ];
  const once = [
    '2026-12-02 note: Sent. They have until 2027-01-01.',
    '2026-12-10 note: Reminder written.',
    '2026-12-11 note: Reminder set aside, not sent.',
  ];

  it('says it once, however often the removal tool wrote it', () => {
    expect(short(timeline({ log, reminderLeftOut: { since: at(11) } }))).toEqual([
      ...once.slice(0, 2),
      '2026-12-11 reminder-left-out: none goes',
      ...once.slice(2),
    ]);
  });

  it('says it without a day when the day is not known', () => {
    expect(short(timeline({ log, reminderLeftOut: { since: undefined } }))).toContain(
      'no day reminder-left-out: none goes',
    );
  });

  it('says it once too when the person wants it again, and has the one after that', () => {
    const after = ['2026-12-28  Reminder written.', '2026-12-29  Reminder sent.'];
    expect(short(timeline({ log: [...log, ...after] }))).toEqual([
      ...once,
      '2026-12-28 note: Reminder written.',
      '2026-12-29 note: Reminder sent.',
    ]);
  });
});

describe('[timeline] the history of a request', () => {
  it('is one list of letters, replies and what the tool noted, the oldest first', () => {
    const answer = letter({
      kind: 'answer',
      followUp: 'answer-wants_id',
      text: 'No.',
      sentAt: at(9),
    });
    const entries = timeline({
      log: [
        '2026-12-01  Letter written.',
        '2026-12-02  Sent. They have until 2027-01-01.',
        '2026-12-07  Reply: wants_id.',
        '2026-12-09  Answer wants id sent.',
      ],
      sent: [letter({ to: 'privacy@example.org', subject: 'Request', sentAt: at(2) }), answer],
      replies: [reply('wants_id', at(6)), reply('done', at(20))],
    });
    expect(short(entries)).toEqual([
      '2026-12-01 note: Letter written.',
      '2026-12-02 letter: Please delete my data.',
      '2026-12-02 note: Sent. They have until 2027-01-01.',
      '2026-12-06 reply: wants_id',
      '2026-12-09 letter: No.',
      '2026-12-09 note: Answer wants id sent.',
      '2026-12-20 reply: done',
    ]);
    expect(entries[1]).toEqual({
      kind: 'letter',
      at: at(2).toISOString(),
      letter: {
        ref,
        kind: 'first-letter',
        text: 'Please delete my data.',
        to: 'privacy@example.org',
        subject: 'Request',
      },
    });
    expect(entries[4]).toMatchObject({ letter: { followUp: 'answer-wants_id', to: undefined } });
  });

  it('has the day of a line right for everybody from Hawaii to New Zealand', () => {
    const [entry] = timeline({ log: ['2026-12-24  Letter written.'] });
    for (const timeZone of ['Pacific/Honolulu', 'Europe/London', 'Pacific/Auckland']) {
      const day = new Date(entry?.at ?? '').toLocaleDateString('en-GB', { timeZone });
      expect(day, timeZone).toBe('24/12/2026');
    }
  });

  it('has a reply once that is in the history and was stored, however late it was read', () => {
    const log = [
      '2026-12-05  Reply: received.',
      '2026-12-06  Reply: received.',
      '2026-12-06  Reply: done.',
    ];
    // The second mail came after midnight where the server is, and before it by its own time.
    const replies = [reply('received', at(4), 'one'), reply('received', at(7, '09:00'), 'two')];
    expect(short(timeline({ log, replies }))).toEqual([
      '2026-12-04 reply: received',
      '2026-12-06 note: Reply: done.',
      '2026-12-07 reply: received',
    ]);
  });

  it('shows what the person said about a form as their words, and not as a reply', () => {
    const log = [
      '2026-12-04  Reply: wants_id.',
      '2026-12-05  Their form demands an identity document.',
      '2026-12-05  Reply: wants_id.',
      '2026-12-05  Answer written (wants_id).',
      '2026-12-08  Reply: wants_id.',
    ];
    const replies = [reply('wants_id', at(4), 'one'), reply('wants_id', at(8), 'two')];
    const said = [
      '2026-12-05 note: Their form demands an identity document.',
      '2026-12-05 note: Answer written (wants_id).',
    ];
    expect(short(timeline({ log, replies }))).toEqual([
      '2026-12-04 reply: wants_id',
      ...said,
      '2026-12-08 reply: wants_id',
    ]);
    // A reply that nobody has stored yet keeps its line.
    expect(short(timeline({ log, replies: [] }))).toEqual([
      '2026-12-04 note: Reply: wants_id.',
      ...said,
      '2026-12-08 note: Reply: wants_id.',
    ]);
  });

  it('keeps the line of a reply that is not the stored one', () => {
    const log = ['2026-12-05  Reply: received.', '2026-12-05  Reply: received.'];
    expect(short(timeline({ log, replies: [reply('received', at(4))] }))).toEqual([
      '2026-12-04 reply: received',
      '2026-12-05 note: Reply: received.',
    ]);
    // It came long after that line.
    expect(timeline({ log, replies: [reply('received', at(20))] })).toHaveLength(3);
  });

  it('takes the times of upstream for letters from before the app noted them', () => {
    const sent = [
      letter(),
      letter({ kind: 'answer', followUp: 'answer-wants_id', text: 'No.' }),
      letter({ kind: 'reminder', followUp: 'reminder', text: 'Again.' }),
    ];
    const more = { reminder: 'sent', remindedAt: at(28) } as const;
    const log = ['2026-12-27  Something.'];
    expect(short(timeline({ log, sent, more }))).toEqual([
      '2026-12-02 letter: Please delete my data.',
      // Nobody knows its time, but it went between the two.
      'no day letter: No.',
      '2026-12-27 note: Something.',
      '2026-12-28 letter: Again.',
    ]);
  });

  it('gives a later first letter no time that is not its own', () => {
    const sent = [letter({ sentAt: at(2) }), letter({ text: 'To another address.' })];
    expect(short(timeline({ sent }))[1]).toBe('no day letter: To another address.');
  });

  it('leaves out a letter that cannot be read, and keeps the rest', () => {
    expect(timeline({ sent: ['unreadable', letter()] })).toHaveLength(1);
  });

  it('has a form that somebody submitted, with the text of the newest one', () => {
    const log = [
      '2026-12-02  Form submitted. They have until 2027-01-01.',
      '2026-12-30  Reminder form submitted. We wait.',
    ];
    const entries = timeline({ log, more: { via: 'form', formText: 'For the form.' } });
    expect(short(entries.filter(({ kind }) => kind === 'form'))).toEqual([
      '2026-12-02 form: no text',
      '2026-12-30 form: For the form.',
    ]);
    expect(entries.find(({ kind }) => kind === 'form')?.at).toBe(at(2).toISOString());
  });

  it('shows a line without a day as it is, behind the one before it', () => {
    const log = ['2026-12-05  One.', 'made up', '2026-12-06  Two.'];
    expect(short(timeline({ log, replies: [reply('done', at(5, '12:00'))] }))).toEqual([
      '2026-12-05 note: One.',
      'no day note: made up',
      '2026-12-05 reply: done',
      '2026-12-06 note: Two.',
    ]);
  });
});
