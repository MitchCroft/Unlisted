import type { WaitingLetter } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { DamagedStateError } from './errors.js';
import { fixtureNames, fixtureText, rawFixture } from './fixtures.test-helper.js';
import { parseUpstreamRecord } from './record.js';

/** [ref, label of the follow-up, kind, upstream's key of the broker], in the order they would go. */
type Row = readonly [string, string | undefined, WaitingLetter['kind'], string];

const WAITING: Readonly<Record<string, readonly Row[]>> = {
  v1203: [
    ['req-b7fd9dfd', 'answer-wants_id', 'answer', 'ca-1000'],
    ['req-a2eb2110', undefined, 'first-letter', 'ca-1162'],
  ],
  v1209: [
    ['req-ab2a06cd', 'answer-wants_id', 'answer', 'ca-1000'],
    ['req-e39e4a5e', undefined, 'first-letter', 'ca-1162'],
  ],
  v1216: [['req-08d3d503', undefined, 'first-letter', 'ca-1162']],
  'head-after-load-v1216': [['req-08d3d503', undefined, 'first-letter', 'ca-1162']],
  v1228: [
    ['req-55598c7a', 'answer-wants_id', 'answer', 'tx-20260085'],
    ['req-62bb3b95', 'final-notice', 'final-notice', 'ca-1050'],
    ['req-74e56030', 'answer-form_broken', 'answer', 'ca-1261'],
    ['req-c6348835', undefined, 'first-letter', 'ca-1000'],
  ],
  v1230: [
    ['req-bd6ed42a', 'answer-wants_id', 'answer', 'me-fdbe79e6'],
    // The mail server refused it by its rules, and it still waits.
    ['req-4778765d', undefined, 'first-letter', 'me-a72efee5'],
  ],
  v1231: [
    // The company pointed to its form once more after that. The answer waits all the same.
    ['req-a2397f32', 'answer-wants_id', 'answer', 'me-4ab76a7d'],
    ['req-250c59fc', undefined, 'first-letter', 'me-22076935'],
  ],
  'v1231-oklahoma': [
    ['req-5bea6c25', 'answer-wants_id', 'answer', 'me-7470a56d'],
    ['req-c8f18fd0', 'reminder', 'reminder', 'me-bf2c35d0'],
    ['req-ae9b5182', undefined, 'first-letter', 'me-39975941'],
  ],
  v0101: [
    ['req-93f971ad', 'answer-wants_id', 'answer', 'me-165ae64b'],
    ['req-dfd749fa', undefined, 'first-letter', 'me-99cdaf2c'],
  ],
};

const FORM_REPLIES = ['req-74e56030', 'req-208b8e02'];

type Json = Record<string, unknown>;

/** A made-up person with one first letter and one answer waiting, for two brokers. */
function state(change: (all: Json, parts: Parts) => unknown = () => undefined): string {
  const parts: Parts = {
    alpha: { name: 'Alpha Synthetic', email: 'privacy@alpha.example.org' },
    bravo: { name: 'Bravo Synthetic', email: 'privacy@bravo.example.org' },
    draft: request('req-1', 'alpha', 'draft', { subject: 'First', body: 'Dear Alpha' }),
    answered: request('req-2', 'bravo', 'answered', { sent_at: 1_798_506_841 }),
    answer: { ref: 'req-2', label: 'answer-wants_id', subject: 'Re: First', body: 'Dear Bravo' },
  };
  const state = {
    profile: { name: 'Zoë Example' },
    brokers: { alpha: parts.alpha, bravo: parts.bravo },
    requests: { 'req-1': parts.draft, 'req-2': parts.answered },
    mail: [parts.answer],
  };
  change(state, parts);
  return JSON.stringify(state);
}
type Parts = Record<'alpha' | 'bravo' | 'draft' | 'answered' | 'answer', Json>;

const request = (ref: string, broker: string, name: string, more: Json): Json => ({
  ref,
  broker,
  state: name,
  sent_at: 0,
  answers: [],
  ...more,
});

const waiting = (text: string): readonly WaitingLetter[] => parseUpstreamRecord(text).waiting;
const refs = (text: string): string[] => waiting(text).map((letter) => letter.ref);

describe('[state-contract] the letters that wait', () => {
  it('has the expected letters here for each fixture folder', () => {
    expect(Object.keys(WAITING).sort()).toEqual(fixtureNames());
  });

  it.each(Object.entries(WAITING))(
    'gives recipient, subject and full text of each one in %s',
    (name, rows) => {
      const { requests, mail, brokers } = rawFixture(name);

      expect(waiting(fixtureText(name))).toEqual(
        rows.map(([ref, followUp, kind, broker]) => {
          const written =
            followUp === undefined
              ? requests[ref]
              : mail.find((item) => item['ref'] === ref && item['label'] === followUp);
          expect(String(written?.['body']).length).toBeGreaterThan(300);
          return {
            ref,
            ...(followUp === undefined ? {} : { followUp }),
            kind,
            brokerName: brokers[broker]?.['name'],
            to: brokers[broker]?.['email'],
            subject: written?.['subject'],
            text: written?.['body'],
            byHandOnly: false,
          };
        }),
      );
    },
  );

  it.each([
    ['a first letter', 'alpha', ['req-2']],
    ['a follow-up', 'bravo', ['req-1']],
  ] as const)('leaves out %s to a broker that is off the list', (_what, broker, left) => {
    expect(refs(state())).toEqual(['req-2', 'req-1']);
    expect(refs(state((_, parts) => (parts[broker]['left_out'] = true)))).toEqual(left);
  });

  it('leaves out a follow-up whose request is gone, and one to a broker without an address', () => {
    const gone = state((all) => delete (all['requests'] as Json)['req-2']);
    expect(refs(gone)).toEqual(['req-1']);
    const noAddress = state((_, { alpha, bravo }) => {
      alpha['email'] = '';
      delete bravo['email'];
    });
    expect(refs(noAddress)).toEqual([]);
  });

  it('leaves out a form that waits, and shows a letter that was sent and goes again', () => {
    expect(refs(state((_, { draft }) => (draft['via'] = 'form')))).toEqual(['req-2']);
    expect(refs(state((_, { draft }) => (draft['sent_at'] = 1_798_506_841)))).toEqual([
      'req-2',
      'req-1',
    ]);
  });

  it('gives each of several letters that wait for one broker', () => {
    const text = state((all, { answer, bravo }) => {
      all['mail'] = [
        answer,
        { ...answer, label: 'reminder' },
        { ...answer, label: 'something-new' },
      ];
      (all['requests'] as Json)['req-3'] = request('req-3', 'bravo', 'draft', {
        subject: 'Again',
        body: 'Dear Bravo',
      });
      bravo['email'] = 'new-address@bravo.example.org';
    });
    expect(
      waiting(text)
        .filter(({ to }) => to === 'new-address@bravo.example.org')
        .map(({ ref, followUp, kind }) => [ref, followUp, kind]),
    ).toEqual([
      ['req-2', 'answer-wants_id', 'answer'],
      ['req-2', 'reminder', 'reminder'],
      ['req-2', 'something-new', 'other'],
      ['req-3', undefined, 'first-letter'],
    ]);
  });

  // Upstream takes a new address from a reply when it is on the broker's own domain. In front of the @
  // it takes letters and digits of every script, also ones that are newer than what Node knows.
  it.each(['dpö', '日本', '٣', 'privacy+1', 'a_.-', '\u0378', '\u{1e900}', '__proto__'])(
    'shows a letter to %s@..., as a reply can name it',
    (name) => {
      const to = `${name}@alpha.example.org`;
      expect(waiting(state((_, { alpha }) => (alpha['email'] = to)))[1]).toMatchObject({ to });
    },
  );

  it('marks a letter that upstream leaves to the person', () => {
    const [answer, first] = waiting(state((_, { alpha }) => (alpha['unseen'] = true)));
    expect(answer?.byHandOnly).toBe(false);
    expect(first?.byHandOnly).toBe(true);
  });

  it('puts what the mail server refused last, as upstream does', () => {
    expect(refs(state((_, { answered }) => (answered['send_refused'] = true)))).toEqual([
      'req-1',
      'req-2',
    ]);
  });

  it('leaves out a new letter to an app platform once the person turned those off', () => {
    const text = (sentAt: number): string =>
      state((all, { draft, alpha }) => {
        Object.assign(all, { avoid_apps: true });
        (all['brokers'] as Json)['app-1'] = alpha;
        Object.assign(draft, { broker: 'app-1', sent_at: sentAt });
      });
    expect(refs(text(0))).toEqual(['req-2']);
    expect(refs(text(1_798_506_841))).toEqual(['req-2', 'req-1']);
  });

  it('shows the text without the hidden characters that upstream takes out before it sends', () => {
    const [answer, first] = waiting(
      state((_, { draft, answer, alpha }) => {
        Object.assign(draft, {
          subject: 'F\u202eirst\u0007',
          body: 'Dear\r\n\tAl\u2066pha\u0085\u{1f600}',
        });
        answer['body'] = 'Zoë\u001b[2J\u200b';
        alpha['name'] = 'Alpha\u0000 \u202aSynthetic';
      }),
    );
    expect(first).toMatchObject({
      subject: 'First ',
      text: 'Dear \n\tAlpha \u{1f600}',
      brokerName: 'Alpha Synthetic',
    });
    expect(answer?.text).toBe('Zoë [2J\u200b');
  });
});

describe('[read-state-defensively] a letter that waits, in a shape upstream does not write', () => {
  const NOT_WHAT_IS_SENT: readonly (readonly [string, (all: Json, parts: Parts) => void])[] = [
    ['a broker that is not in the list', (all) => delete (all['brokers'] as Json)['alpha']],
    ['a broker called __proto__', (_, { draft }) => (draft['broker'] = '__proto__')],
    ['a broker called constructor', (_, { draft }) => (draft['broker'] = 'constructor')],
    ['a broker that is not a record', (all) => ((all['brokers'] as Json)['bravo'] = 'Bravo')],
    ['a list of brokers', (all) => (all['brokers'] = [])],
    ['a recipient that is not text', (_, { alpha }) => (alpha['email'] = ['a@example.org'])],
    [
      'a recipient with hidden characters',
      (_, { alpha }) => (alpha['email'] = 'a@\u202eb.example'),
    ],
    ['a recipient on two lines', (_, { bravo }) => (bravo['email'] = 'a@example.org\nb')],
    ['a broker name with half a character', (_, { alpha }) => (alpha['name'] = 'Al\ud83d')],
    ['a first letter without a text', (_, { draft }) => delete draft['body']],
    ['a follow-up without a subject', (_, { answer }) => delete answer['subject']],
    ['a text that is a number', (_, { answer }) => (answer['body'] = 7)],
    ['a text with half a character', (_, { draft }) => (draft['body'] = 'Dear \ud83d')],
    ['a first letter with the reference of another', (_, { draft }) => (draft['ref'] = 'req-2')],
    ['a first letter without its reference', (_, { draft }) => delete draft['ref']],
    [
      'a follow-up that says it is a first letter',
      (_, { answer }) => (answer['label'] = 'request'),
    ],
    ['two follow-ups with one name', (all, { answer }) => (all['mail'] = [answer, answer])],
    ['a mark that is not yes or no', (_, { alpha }) => (alpha['left_out'] = 'no')],
    ['a mark for the person that is not yes or no', (_, { bravo }) => (bravo['unseen'] = 1)],
    [
      'an alias service that changes the recipient',
      (all) => (all['simplelogin'] = { choice: 'auto' }),
    ],
  ];

  it.each(NOT_WHAT_IS_SENT)('refuses %s, and repeats nothing of it', (_what, change) => {
    const text = state(change);
    let error: unknown;
    try {
      parseUpstreamRecord(text);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DamagedStateError);
    expect(String(error)).not.toMatch(/alpha|bravo|req-|example|proto/i);
  });

  it('refuses a list of read mail that is not a list of text', () => {
    expect(() => parseUpstreamRecord(state((all) => (all['read'] = [7])))).toThrow(
      DamagedStateError,
    );
    expect(
      parseUpstreamRecord(state((all) => (all['read'] = ['<1@example.org>']))).mailRead,
    ).toEqual(['<1@example.org>']);
  });
});

describe('[state-contract] the letter that went', () => {
  const sentLetter = (text: string, ref: string) =>
    parseUpstreamRecord(text).requests.find((candidate) => candidate.ref === ref)?.sentLetter;

  it.each(FORM_REPLIES)('is still given for %s, after the broker asked for its form', (ref) => {
    const raw = rawFixture('v1228').requests[ref];
    const found = parseUpstreamRecord(fixtureText('v1228')).requests.find((r) => r.ref === ref);

    expect(raw?.['email_body']).toContain('To the privacy contact at');
    expect(found?.sentLetter).toEqual({ subject: raw?.['subject'], text: raw?.['email_body'] });
    expect(found?.formText).toBe(raw?.['body']);
  });

  it.each([
    ['went by email', 'req-3c050abf', true],
    ['has not gone', 'req-c6348835', false],
    ['was a form from the start', 'req-16723ebb', false],
  ])('of a request that %s (%s): %s', (_what, ref, went) => {
    const raw = rawFixture('v1228').requests[ref];
    expect(sentLetter(fixtureText('v1228'), ref)).toEqual(
      went ? { subject: raw?.['subject'], text: raw?.['body'] } : undefined,
    );
  });

  // sent-letter.test.ts has the rest.
  it('is unknown when the history does not say that it went', () => {
    const text = state((_, { answered }) => Object.assign(answered, { subject: 'A', body: 'B' }));
    expect(sentLetter(text, 'req-2')).toBe('unknown');
  });
});
