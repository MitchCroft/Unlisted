import { describe, expect, it } from 'vitest';
import { JobArgumentError, checkJobArguments, type JobArguments } from './job-arguments.js';

const HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

describe('[isolation-rule-6] checkJobArguments', () => {
  it.each<[string, JobArguments]>([
    ['nothing', {}],
    ['limits for what is written', { atMostLetters: 20, atMostForms: 0 }],
    ['an approval of what was shown', { approved: HASH, atMostLetters: 50 }],
    [
      'letters to set aside',
      {
        action: 'set-aside',
        letters: ['req-549c0580', 'req-549c0580:final-notice', 'req-1a2b3c4d:answer-wants_id'],
        shown: [HASH, HASH, HASH],
      },
    ],
    ['a letter that was sent by hand', { action: 'mark-sent', letters: ['req-1a2b3c4d:reminder'] }],
    [
      'every follow-up that upstream writes',
      {
        letters: [
          'req-1a2b3c4d:answer-form_broken',
          'req-1a2b3c4d:answer-form_details',
          'req-1a2b3c4d:answer-partial',
          'req-1a2b3c4d:answer-refused',
          'req-1a2b3c4d:answer-use_form',
          'req-1a2b3c4d:answer-wants_details',
          'req-1a2b3c4d:answer-wants_id',
          'req-1a2b3c4d:final-notice',
          'req-1a2b3c4d:reminder',
        ],
      },
    ],
    ['an answer that somebody pasted, by the id of the job alone', { action: 'add-reply' }],
    [
      'a form that does not work',
      { action: 'report-form', letters: ['req-549c0580'], problem: 'demands-id' },
    ],
    [
      'a mailbox to test, by the id in the app',
      { mailbox: '0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01' },
    ],
  ])('accepts %s', (_what, given) => {
    expect(() => {
      checkJobArguments(given);
    }).not.toThrow();
  });

  /** Made-up personal data in every form in which it could be handed over by mistake. */
  const PRIVATE: readonly [string, unknown][] = [
    ['a first name', 'Marker'],
    ['a name', 'Marker Example'],
    ['a name like a reference', 'marker-example'],
    ['a birth date', '1980-01-31'],
    ['a birth date as a number', 19_800_131],
    ['a phone number', '61491570156'],
    ['a phone number with a plus', '+61491570156'],
    ['a phone number as a number', 61_491_570_156],
    ['an email address', 'marker@example.org'],
    ['a password', 'hunter2marker'],
    ['a password in letters and numbers of the length of a hash', 'marker12'.repeat(8)],
    ['a path', '/marker/people'],
    ['a sentence', 'Dear Marker'],
    ['two lines after a reference', 'req-549c0580\nmarker'],
    ['a name after a reference', 'req-549c0580:Marker Example'],
    ['a name like a follow-up after a reference', 'req-549c0580:marker-example'],
    ['a name like an answer after a reference', 'req-549c0580:answer-marker'],
    ['a name after a follow-up', 'req-549c0580:reminder-marker'],
    ['a number after a reference', 'req-549c0580:61491570156'],
    ['a name in place of a reference', 'req-marker'],
    ['nothing at all', ''],
    ['no value', null],
    ['something inside something', { name: 'marker' }],
    ['a list in a list', [['marker']]],
  ];
  const NAMES = [
    'brokers',
    'atMostLetters',
    'atMostForms',
    'approved',
    'action',
    'letters',
    'shown',
    'problem',
    'mailbox',
  ];

  it.each(PRIVATE)('refuses %s, wherever it stands, without repeating it', (_what, value) => {
    const given = [
      ...NAMES.map((name) => ({ [name]: value })),
      { letters: [value] },
      { letters: ['req-549c0580', value] },
      { shown: [HASH, value] },
      { note: value },
    ];
    for (const one of given) {
      let error: unknown;
      try {
        checkJobArguments(one);
      } catch (thrown) {
        error = thrown;
      }
      expect(error, JSON.stringify(one)).toBeInstanceOf(JobArgumentError);
      expect(String(error).toLowerCase()).not.toMatch(/marker|1980|614915/);
    }
  });

  // Somebody may have gone back to fewer companies while the job waited, so the person is asked instead.
  it('refuses to be told which companies to write to', () => {
    for (const brokers of ['people-search', 'all']) {
      const given: object = { brokers, atMostLetters: 20 };
      expect(() => {
        checkJobArguments(given);
      }).toThrow(JobArgumentError);
    }
  });

  // The database of a newer or damaged app can hold anything there.
  it.each<[string, unknown]>([
    ['nothing', null],
    ['no value', undefined],
    ['a list', []],
    ['a text', ''],
    ['a number', 5],
  ])('refuses %s in place of arguments', (_what, given) => {
    expect(() => {
      checkJobArguments(given as JobArguments);
    }).toThrow(JobArgumentError);
  });

  it.each<[string, unknown]>([
    ['a name that it does not know', { marker: true }],
    ['a name that every object has', { constructor: 'marker' }],
    ['a number below zero', { atMostLetters: -1 }],
    ['half a letter', { atMostLetters: 1.5 }],
    ['a number that JSON does not have', { atMostLetters: Number.NaN }],
    ['more letters than there are brokers', { atMostLetters: 100_000 }],
    ['a follow-up without a reference', { letters: ['final-notice'] }],
    ['two follow-ups in one', { letters: ['req-549c0580:reminder:final-notice'] }],
    ['one reference that is not in a list', { letters: 'req-549c0580' }],
  ])('refuses %s', (_what, given) => {
    expect(() => {
      checkJobArguments(given as JobArguments);
    }).toThrow(JobArgumentError);
  });
});
