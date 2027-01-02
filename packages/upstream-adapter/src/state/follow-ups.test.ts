import type { UpstreamRequest } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { DamagedStateError } from './errors.js';
import { parseUpstreamRecord } from './record.js';

type Json = Record<string, unknown>;

const DAY = 86_400;
const SENT_AT = 1_798_506_841;
const REMINDED_AT = SENT_AT + 31 * DAY;
const SENT = 'Sent. They have until 2027-01-28.';
const DEMAND = ['Reply: wants_id.', 'Answer written (wants_id).'];
const WAITING_ANSWER = [{ label: 'answer-wants_id' }];
const WAITING_REMINDER = [{ label: 'reminder' }];

interface Given {
  readonly request?: Json;
  /** The history after the letter went. */
  readonly log?: readonly string[];
  readonly mail?: readonly { readonly label: string }[];
  readonly broker?: Json;
  readonly state?: Json;
}

/** What is read of one request to a broker, whose letter went. */
function read({ request, log = [], mail = [], broker, state }: Given): UpstreamRequest {
  const record = {
    profile: { name: 'Zoë Example', place: 'australia' },
    brokers: {
      alpha: {
        name: 'Alpha Synthetic',
        email: 'privacy@alpha.example.org',
        website: 'https://alpha.example.org',
        ...broker,
      },
    },
    requests: {
      'req-1': {
        ref: 'req-1',
        broker: 'alpha',
        state: 'sent',
        sent_at: SENT_AT,
        due_at: SENT_AT + 30 * DAY,
        log: ['Letter written.', SENT, ...log].map((line) => `2026-12-29  ${line}`),
        ...request,
      },
    },
    mail: mail.map((item) => ({ ref: 'req-1', subject: 'Subject', body: 'Text', ...item })),
    ...state,
  };
  const [found] = parseUpstreamRecord(JSON.stringify(record)).requests;
  if (found === undefined) throw new Error('Expected a request');
  return found;
}

const ANSWERED = { state: 'answered', answers: ['wants_id'] };
const REMINDED = { reminded: REMINDED_AT };

describe('[read-state-defensively] what became of the newest answer', () => {
  it.each<[string, UpstreamRequest['answer'], Given]>([
    ['none was written', 'not_sent', {}],
    ['it waits', 'queued', { request: ANSWERED, log: DEMAND, mail: WAITING_ANSWER }],
    ['it went', 'sent', { request: ANSWERED, log: [...DEMAND, 'Answer wants id sent.'] }],
    [
      'it was set aside',
      'set_aside',
      { request: ANSWERED, log: [...DEMAND, 'Answer wants id set aside, not sent.'] },
    ],
    [
      'the broker had no address for it',
      'not_sent',
      { request: ANSWERED, log: DEMAND, broker: { email: '' } },
    ],
    [
      'it is about a form and went',
      'sent',
      {
        request: { state: 'answered', answers: ['form_broken'] },
        log: ['Form or verification link broken.', 'Answer form broken sent.'],
      },
    ],
    [
      'it asks to search again and went',
      'sent',
      {
        request: { state: 'answered', answers: ['partial'] },
        log: [
          'Reply: no_record.',
          'Asked them to search by name and every address.',
          'Answer partial sent.',
        ],
      },
    ],
    [
      'the person skipped the broker, and upstream sends it all the same',
      'queued',
      { request: ANSWERED, log: DEMAND, mail: WAITING_ANSWER, state: { skip: ['alpha'] } },
    ],
    [
      'the person has to send it by hand',
      'queued',
      { request: ANSWERED, log: DEMAND, mail: WAITING_ANSWER, broker: { unseen: true } },
    ],
  ])('says so when %s', (_what, answer, given) => {
    expect(read(given).answer).toBe(answer);
  });

  // The answer before it went, which is also in the history.
  const EARLIER = [...DEMAND, 'Answer wants id sent.'];
  const NEWER = [...EARLIER, 'Reply: wants_details.', 'Answer written (wants_details).'];
  const TWO = { state: 'answered', answers: ['wants_id', 'wants_details'] };
  it.each<[string, UpstreamRequest['answer'], Given]>([
    ['waits', 'queued', { log: NEWER, mail: [{ label: 'answer-wants_details' }] }],
    ['went', 'sent', { log: [...NEWER, 'Answer wants details sent.'] }],
    [
      'was set aside',
      'set_aside',
      { log: [...NEWER, 'Answer wants details set aside, not sent.'] },
    ],
    ['had no address', 'not_sent', { log: NEWER, broker: { email: '' } }],
    [
      'asks to search again, and nothing says that it went',
      'not_sent',
      { log: [...EARLIER, 'Asked them to search by name and every address.'] },
    ],
    [
      'waits where no send takes it',
      'not_sent',
      { log: EARLIER, mail: [{ label: 'answer-form_broken' }], broker: { left_out: true } },
    ],
  ])('is not told by an earlier one that went: the newest %s', (_what, answer, given) => {
    expect(read({ request: TWO, ...given }).answer).toBe(answer);
  });

  it.each<[string, Given]>([
    ['the broker is off the list', { broker: { left_out: true } }],
    ['the broker has no address any more', { broker: { email: '' } }],
  ])('never waits when no send takes it, because %s', (_what, given) => {
    const waiting = { request: ANSWERED, log: DEMAND, mail: WAITING_ANSWER };
    expect(read(waiting).answer).toBe('queued');
    expect(read({ ...waiting, ...given }).answer).toBe('not_sent');
  });

  it.each(['reminder', 'final-notice'])('does not wait when only a %s does', (label) => {
    expect(read({ mail: [{ label }] }).answer).toBe('not_sent');
    const went = { request: ANSWERED, log: [...DEMAND, 'Answer wants id sent.'] };
    expect(read({ ...went, mail: [{ label }] }).answer).toBe('sent');
  });

  it('waits also after the broker reported an opt-out', () => {
    const request = { state: 'suppressed', answers: ['wants_id'] };
    const log = [...DEMAND, 'Reply: suppressed.'];
    expect(read({ request, log, mail: WAITING_ANSWER }).answer).toBe('queued');
  });

  it('cannot be told when the history of an answered request does not name one', () => {
    expect(read({ request: ANSWERED }).answer).toBe('unknown');
    expect(read({ request: { ...ANSWERED, log: undefined } }).answer).toBe('unknown');
  });

  it('cannot be told when it was only recorded along with something else that went', () => {
    // Upstream takes all that waits off the queue then, also what no mail server got.
    const log = [...DEMAND, 'Reply: moved.', SENT, 'Answer wants id sent.'];
    expect(read({ request: ANSWERED, log }).answer).toBe('unknown');
    const both = [...DEMAND, SENT, 'Reminder sent.', 'Answer wants id sent.'];
    expect(read({ request: ANSWERED, log: both }).answer).toBe('unknown');
  });

  it('is not taken from what a broker or a mail server wrote', () => {
    const log = [
      ...DEMAND,
      'Their reference: Answer wants id sent.',
      'Your mail server refused this email: Answer wants id sent.',
    ];
    const refused = { request: ANSWERED, log, mail: WAITING_ANSWER };
    expect(read(refused).answer).toBe('queued');
    expect(read({ ...refused, mail: [], broker: { email: '' } }).answer).toBe('not_sent');
  });
});

describe('[read-state-defensively] what became of the reminder', () => {
  const WRITTEN = ['Reminder written.'];
  const WENT = [...WRITTEN, 'Reminder sent.'];
  const PLACED = ['Reminder placed on your forms page.'];
  const AS_FORM = { state: 'form', via: 'form', ...REMINDED };

  it.each<[string, UpstreamRequest['reminder'], Given]>([
    ['none was written yet', 'not_written', {}],
    ['it waits', 'queued', { request: REMINDED, log: WRITTEN, mail: WAITING_REMINDER }],
    ['it went', 'sent', { request: REMINDED, log: WENT }],
    [
      'it went, and the broker lost its address and page after that',
      'sent',
      { request: REMINDED, log: WENT, broker: { email: '', website: '' } },
    ],
    [
      'it was set aside, so that upstream writes it again',
      'not_written',
      { log: [...WRITTEN, 'Reminder set aside, not sent.'] },
    ],
    [
      'the person has to send it by hand',
      'queued',
      { request: REMINDED, log: WRITTEN, mail: WAITING_REMINDER, broker: { unseen: true } },
    ],
    ['it waits as a form', 'queued', { request: AS_FORM, log: PLACED, broker: { email: '' } }],
    [
      'it waits as a form that does not work',
      'queued',
      {
        request: { ...AS_FORM, state: 'form_blocked', form_previous: 'form' },
        log: [...PLACED, 'Form or verification link broken.'],
        broker: { email: '' },
      },
    ],
    [
      'it waits as a form, and a follow-up about that form waits too',
      'queued',
      {
        request: { ...AS_FORM, state: 'form_followup', form_previous: 'form' },
        log: [...PLACED, 'Form or verification link broken.'],
        mail: [{ label: 'answer-form_broken' }],
      },
    ],
    [
      'it went as a form',
      'sent',
      {
        request: { ...AS_FORM, state: 'sent' },
        log: [...PLACED, 'Reminder form submitted. They have until 2027-02-12.'],
        broker: { email: '' },
      },
    ],
  ])('says so when %s', (_what, reminder, given) => {
    expect(read(given).reminder).toBe(reminder);
  });

  /** Upstream writes no more reminders to such a broker. */
  const NO_MORE: readonly (readonly [string, Given])[] = [
    ['the person skipped the broker', { state: { skip: ['alpha'] } }],
    ['the broker is off the list', { broker: { left_out: true } }],
    ['the record no longer has the broker', { state: { brokers: {} } }],
    [
      'the person moved to a place with a list of its own',
      { state: { profile: { name: 'Zoë Example', place: 'hong_kong' } } },
    ],
    [
      'the person moved away from a place with a list of its own',
      { request: { regional_place: 'hong_kong' } },
    ],
  ];

  it.each(NO_MORE)('is none when %s', (_what, given) => {
    expect(read(given).reminder).toBe('none');
  });

  it.each(NO_MORE)('is over when one went and %s, because nothing follows it', (_what, given) => {
    const went = { ...REMINDED, ...given.request };
    expect(read({ ...given, request: went, log: WENT }).reminder).toBe('no_further');
  });

  it.each<[string, Given]>([
    ['the broker is off the list', { broker: { left_out: true } }],
    ['the broker has no address any more', { broker: { email: '' } }],
  ])('never waits when no send takes it, because %s', (_what, given) => {
    const waiting = { request: REMINDED, log: WRITTEN, mail: WAITING_REMINDER };
    expect(read(waiting).reminder).toBe('queued');
    expect(read({ ...waiting, ...given }).reminder).toBe('none');
  });

  it('does not wait as a form of a broker that the person skipped', () => {
    const given = { request: AS_FORM, log: PLACED, broker: { email: '' } };
    expect(read({ ...given, state: { skip: ['alpha'] } }).reminder).toBe('none');
  });

  it('never went when its form was not submitted and waits no more', () => {
    const request = { ...REMINDED, ...ANSWERED, via: 'form' };
    const given = { request, log: [...PLACED, ...DEMAND], broker: { email: '' } };
    expect(read(given)).toMatchObject({ reminder: 'never_went', answer: 'not_sent' });
  });

  // Upstream leaves `form_previous` behind when the broker writes while the form is on hold.
  const ON_HOLD = [...PLACED, 'Form or verification link broken.'];
  it.each<[string, Json, Given]>([
    ['asked for an ID', ANSWERED, { log: [...ON_HOLD, ...DEMAND], broker: { email: '' } }],
    [
      'asked for an ID and got our answer',
      ANSWERED,
      { log: [...ON_HOLD, ...DEMAND, 'Answer wants id sent.'] },
    ],
    [
      'reported an opt-out',
      { state: 'suppressed' },
      { log: [...ON_HOLD, 'Reply: suppressed.'], broker: { email: '' } },
    ],
    [
      'named a new address, and the letter went there',
      { state: 'sent', via: undefined },
      { log: [...ON_HOLD, 'Reply: moved.', SENT] },
    ],
  ])('never went when its form was on hold, and then the broker %s', (_what, now, given) => {
    const request = { ...AS_FORM, form_previous: 'form', ...now };
    expect(read({ ...given, request }).reminder).toBe('never_went');
  });

  // Upstream names nobody to complain to there, so this is another answer than that one never went.
  it.each(NO_MORE)('is none when its form waits no more and %s', (_what, given) => {
    const request = { ...REMINDED, ...ANSWERED, via: 'form', ...given.request };
    const broker = { email: '', ...given.broker };
    const placed = { ...given, request, broker, log: [...PLACED, ...DEMAND] };
    expect(read(placed).reminder).toBe('none');
  });

  it.each([
    ['has no due date', { due_at: 0 }],
    ['has not gone', { state: 'draft', sent_at: 0, due_at: 0, subject: 'Subject', body: 'Text' }],
  ])('is none while the request %s', (_what, request) => {
    expect(read({ request }).reminder).toBe('none');
  });

  it.each([
    ['nothing at all', { website: '' }, {}, 'none'],
    ['a page that is no web address', { website: 'by post' }, {}, 'none'],
    ['a page without https', { website: 'www.alpha.example.org;' }, {}, 'not_written'],
    [
      'a privacy page',
      { website: '', rights_url: 'http://alpha.example.org/p' },
      {},
      'not_written',
    ],
    [
      'the form in its reply',
      { website: '' },
      { form_url: 'https://alpha.example.org/form' },
      'not_written',
    ],
    ['a link cut short', { website: '' }, { form_url: 'https://alpha.example.org/…' }, 'none'],
  ])('needs a form when the broker has no address, and it has %s', (_what, broker, request, is) => {
    expect(read({ broker: { email: '', ...broker }, request }).reminder).toBe(is);
  });

  it.each<[string, Given]>([
    ['does not name it', {}],
    ['only says that it was written', { log: WRITTEN }],
    ['says that it was set aside', { log: [...WRITTEN, 'Reminder set aside, not sent.'] }],
    ['has it only along with the letter', { log: [...WRITTEN, SENT, 'Reminder sent.'] }],
    ['is not one', { request: { ...REMINDED, log: 'Reminder sent.' } }],
  ])('cannot be told when it has a time, and the history %s', (_what, given) => {
    expect(read({ request: REMINDED, ...given }).reminder).toBe('unknown');
  });

  it.each([
    ['a list of skipped brokers that is none', { state: { skip: 'alpha' } }],
    ['a broker with an odd mark', { broker: { left_out: 'yes' } }],
  ])('refuses %s, which upstream never writes', (_what, given) => {
    expect(() => read(given)).toThrow(DamagedStateError);
  });
});

describe('[read-state-defensively] the other facts for a status', () => {
  it.each([
    ['as for the place', 30, 30],
    ['longer than for the place', 52, 52],
    ['when the two times are a second apart', 30 + 1 / DAY, 30],
  ])('gives how long upstream waits, from the dates of the request: %s', (_what, days, whole) => {
    const request = { due_at: Math.round(SENT_AT + days * DAY) };
    expect(read({ request }).reminderAfterDays).toBe(whole);
  });

  it.each([
    ['there is no due date', 0],
    ['the clock stood wrong, and the due date is before the letter', SENT_AT - DAY],
  ])('gives no days when %s', (_what, due) => {
    expect(read({ request: { due_at: due } })).not.toHaveProperty('reminderAfterDays');
  });

  it("knows the person's own phone company", () => {
    expect(read({}).ownPhoneCompany).toBe(false);
    const brokers = {
      'tel-alpha': { name: 'Alpha Telephone', email: 'privacy@alpha.example.org' },
    };
    expect(read({ request: { broker: 'tel-alpha' }, state: { brokers } }).ownPhoneCompany).toBe(
      true,
    );
  });
});

describe('[events] the lines that say that something went', () => {
  it.each<[string, readonly string[], readonly string[]]>([
    ['nothing', [], []],
    ['an answer', [...DEMAND, 'Answer wants id sent.'], ['4 answer']],
    ['a reminder', ['Reminder written.', 'Reminder sent.'], ['3 reminder']],
    ['a final notice', ['Reply: refused.', 'Final notice sent.'], ['3 final-notice']],
    ['the same letter to another address', ['Reply: moved.', SENT], ['3 first-letter']],
    ['a letter that upstream takes for a form', ['Form submitted. They have.'], ['2 first-letter']],
    [
      'one that was refused, set aside, or came back',
      [
        'Your mail server refused this email: 5.7.1 marker sent.',
        'Final notice set aside, not sent.',
        'Bounced: privacy@alpha.example.org does not exist.',
        'Reply: Reminder sent.',
      ],
      [],
    ],
    [
      'an answer that was only noted along with the letter',
      [...DEMAND, 'Reply: moved.', SENT, 'Answer wants id sent.'],
      ['5 first-letter'],
    ],
  ])('are right for %s', (_what, log, expected) => {
    const lines = read({ log }).wentLines?.map(({ line, what }) => `${String(line)} ${what}`);
    expect(lines).toEqual(['1 first-letter', ...expected]);
  });

  it('of replies are told apart, each with its place and what upstream took it to mean', () => {
    const log = [
      '2026-12-01  Letter written.',
      '2026-12-04  Reply: received.',
      '2026-12-04  Reply: received.',
      'Reply: odd.',
      '2026-12-05  Note: Reply: done.',
      '2026-12-06  Reply: done. More',
      '2026-12-07  Reply: done.',
    ];
    expect(read({ request: { log } }).replyLines).toEqual([
      { line: 1, kind: 'received', day: '2026-12-04' },
      { line: 2, kind: 'received', day: '2026-12-04' },
      { line: 3, kind: 'odd' },
      { line: 6, kind: 'done', day: '2026-12-07' },
    ]);
    expect(read({ request: { log: log.slice(0, 1) } }).replyLines).toBeUndefined();
  });

  describe('after the person said that the form demands an ID', () => {
    const SAID = '2026-12-05  Their form demands an identity document.';
    const WENT = '2026-12-01  Sent. They have until 2026-12-31.';
    const ASKED = '2026-12-04  Reply: use_form.';
    const NOTED = '2026-12-05  Reply: wants_id.';
    const WRITTEN = '2026-12-05  Answer written (wants_id).';
    const LATER = '2026-12-09  Reply: done.';
    const linesOf = (log: readonly string[], broker = {}) =>
      read({ request: { log }, broker }).replyLines?.map(
        ({ line, kind }) => `${String(line)} ${kind}`,
      );

    it('have no reply for the line that upstream notes for those words', () => {
      expect(linesOf([WENT, ASKED, SAID, NOTED, WRITTEN, LATER])).toEqual(['1 use_form', '5 done']);
      expect(linesOf([WENT, SAID, NOTED])).toBeUndefined();
      // The form had waited as the first letter, so upstream notes that it went as well.
      const submitted = '2026-12-05  Form submitted. They have until 2027-01-04.';
      expect(linesOf([WENT, SAID, submitted, NOTED, LATER])).toEqual(['4 done']);
      expect(linesOf([WENT, SAID, NOTED, SAID, NOTED, LATER])).toEqual(['5 done']);
    });

    it.each([
      ['a day later', [WENT, SAID, '2026-12-06  Reply: wants_id.'], {}, ['2 wants_id']],
      ['when no letter had gone', [SAID, NOTED], {}, ['1 wants_id']],
      ['when the company has no address', [WENT, SAID, NOTED], { email: '' }, ['2 wants_id']],
      ['before it', [WENT, NOTED, SAID], {}, ['1 wants_id']],
    ] as const)('have what the company wrote %s', (_when, log, broker, expected) => {
      expect(linesOf(log, broker)).toEqual(expected);
    });
  });

  it('say whether somebody noted that the form demands an ID', () => {
    const log = [
      '2026-12-01  Form submitted.',
      '2026-12-02  Their form demands an identity document.',
    ];
    expect(read({ request: { log } }).formDemandsId).toBe(true);
    expect(read({ request: { log: log.slice(0, 1) } }).formDemandsId).toBeUndefined();
  });

  it('are left out when nothing went', () => {
    expect(read({ request: { log: ['2026-12-29  Letter written.'] } }).wentLines).toBeUndefined();
  });
});

describe('[read-state-defensively] [status-mapping] whether upstream writes more to a company', () => {
  it.each<[string, UpstreamRequest['noLongerHandled'], Given]>([
    ['nothing is said of it', undefined, {}],
    ['the person skipped another one', undefined, { state: { skip: ['bravo'] } }],
    ['the person skipped it', 'left-out', { state: { skip: ['alpha'] } }],
    ['it is off the list', 'off-the-list', { broker: { left_out: true } }],
    [
      // Nothing goes to it at all then, and after a skip alone an answer does.
      'both are so',
      'off-the-list',
      { broker: { left_out: true }, state: { skip: ['alpha'] } },
    ],
    ['it is on the list again', undefined, { broker: { left_out: false } }],
  ])('is read when %s', (_what, expected, given) => {
    expect(read(given).noLongerHandled).toBe(expected);
  });
});
