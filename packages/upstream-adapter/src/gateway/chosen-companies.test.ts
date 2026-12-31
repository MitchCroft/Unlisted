import { asRequestRef } from '@unlisted/core';
import type { ChosenCompanies, PrepareOptions, PrepareResult, SendResult } from '@unlisted/core';
import { HELD, NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { UpstreamMcpError } from '../mcp/index.js';
import { MAILBOX } from './every-method.test-helper.js';
import {
  answers,
  failureOf,
  person,
  says,
  ScriptedUpstream,
  type Answers,
  type EditedState,
} from './scripted-upstream.test-helper.js';
import { recordOf, sending } from './send-scripted.test-helper.js';

// What the suite of the gateway cannot show: what upstream is asked, and what happens when it answers
// something else or is cut off. Upstream here has these companies, and a request of each waits.

const PEOPLE_SEARCH: PrepareOptions = {
  brokers: 'people-search',
  workContacts: false,
  mayHaveGone: [],
};
const ALL: PrepareOptions = { ...PEOPLE_SEARCH, brokers: 'all' };
const NOTHING_NEW = { letters: 0, forms: 0, reminders: 0, notTakenOut: [] };

interface Company {
  readonly name: string;
  readonly isPeopleSearch?: boolean;
  readonly alias?: string;
  /** More of its request, or of its entry in the list. */
  readonly request?: Record<string, unknown>;
  readonly broker?: Record<string, unknown>;
}

const refOf = (at: number): string => `req-${at.toString(16).padStart(8, '0')}`;

const namesIn = ({ brokers }: EditedState, key: string): string[] =>
  [brokers[key]?.['name'], brokers[key]?.['alias'] ?? ''].map((name) => String(name).toLowerCase());

/** `fdb_find_brokers` as the pinned release does it: sorted by name, and never more than 50. */
const finding =
  (companies: readonly Company[]): Answers =>
  ({ text = '', type }, { edit }) => {
    let value: unknown;
    edit((state) => {
      expect(type).toBe('people-search');
      const found = companies
        .map((company, at) => ({ ...company, at, key: `made-${String(at)}` }))
        .filter(({ isPeopleSearch }) => isPeopleSearch)
        .filter(({ key }) =>
          namesIn(state, key).some((name) => name.includes(text.trim().toLowerCase())),
        )
        .sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1))
        .map(({ name, at }) => ({
          name,
          requests: refOf(at) in state.requests ? [{ ref: refOf(at), state: 'draft' }] : [],
        }));
      value = { matching: found.length, brokers: found.slice(0, 50) };
    });
    return { ok: true, value };
  };

/** `fdb_skip_brokers` as the pinned release does it for a first letter, and to take a broker back. */
const skipping: Answers = ({ text = '', undo }, { edit }) => {
  let brokers: unknown[] = [];
  edit((state) => {
    const request = state.requests[text];
    const keys =
      request === undefined
        ? Object.keys(state.brokers).filter((key) =>
            namesIn(state, key).some((name) => name.includes(text.trim().toLowerCase())),
          )
        : [String(request['broker'])];
    const { skip = [] } = state as { skip?: string[] };
    const others = skip.filter((key) => !keys.includes(key));
    Object.assign(state, { skip: undo === 'yes' ? others : [...others, ...keys] });
    if (undo !== 'yes') {
      for (const [ref, { broker, state: how, sent_at: sentAt }] of Object.entries(state.requests)) {
        if (keys.includes(String(broker)) && how === 'draft' && sentAt === 0) {
          Reflect.deleteProperty(state.requests, ref);
        }
      }
    }
    brokers = keys.map((key) => state.brokers[key]?.['name']);
  });
  return { ok: true, value: { brokers, skipped_now: undo !== 'yes' } };
};

function upstreamWith(
  companies: readonly Company[],
  tools: Readonly<Record<string, Answers>> = {},
  leftOut: readonly number[] = [],
): ScriptedUpstream {
  const scripted = new ScriptedUpstream(onTestFinished, {
    fdb_find_brokers: finding(companies),
    fdb_skip_brokers: skipping,
    fdb_write_letters: answers({ letters: [] }),
    fdb_forms: answers({ forms: [] }),
    fdb_chase: answers({ reminders: [] }),
    fdb_status: answers({ by_state: {} }),
    fdb_send: sending(),
    ...tools,
  });
  scripted.edit((state) => {
    const letter = state.requests['req-c6348835'];
    Object.assign(state, { mail: [], requests: {}, brokers: {} });
    Object.assign(state, { skip: leftOut.map((at) => `made-${String(at)}`) });
    for (const [at, { name, alias, request = {}, broker = {} }] of companies.entries()) {
      const key = `made-${String(at)}`;
      state.brokers[key] = {
        name,
        email: `privacy@${key}.example.org`,
        ...(alias === undefined ? {} : { alias }),
        ...broker,
      };
      if (leftOut.includes(at)) continue;
      const ref = refOf(at);
      state.requests[ref] = { ...structuredClone(letter), ref, broker: key, ...request };
    }
  });
  return scripted;
}

const prepare = (
  { gateway }: ScriptedUpstream,
  what: PrepareOptions = PEOPLE_SEARCH,
): Promise<PrepareResult> => gateway.prepare(person, what, NEVER_STOPS);

const send = async (
  scripted: ScriptedUpstream,
  chosen: ChosenCompanies,
  hold = HELD,
): Promise<SendResult> => {
  const { waiting: approved } = await recordOf(scripted);
  const options = { approved, chosen, acceptFirstLetterWarning: true };
  return scripted.gateway.sendQueued(person, MAILBOX, options, hold);
};

const companiesThatWait = async (scripted: ScriptedUpstream): Promise<string[]> =>
  (await recordOf(scripted)).requests.map(({ brokerName }) => brokerName);

const leftOutIn = (scripted: ScriptedUpstream): unknown => {
  let skip: unknown;
  scripted.edit((state) => {
    skip = (state as { skip?: unknown }).skip;
  });
  return skip;
};

const times = ({ toolsCalled }: ScriptedUpstream, tool: string): number =>
  toolsCalled.filter((name) => name === tool).length;

/** The names of a real list differ, so these do too. */
const nameAt = (at: number, kind: string): string =>
  `${String.fromCharCode(65 + (at % 26), 97 + ((at * 7) % 26))} ${kind} ${String(at)}`;

describe('[contract-tests] what waits for companies that are not chosen any more', () => {
  it('is told apart from the rest with more companies of a kind than upstream lists at once, in few calls', async () => {
    const small = Array.from({ length: 75 }, (_, at) => ({
      name: nameAt(at, 'Finder'),
      isPeopleSearch: true,
    }));
    const others = Array.from({ length: 12 }, (_, at) => ({ name: nameAt(at, 'Marketer') }));
    const companies = [...others, ...small];
    const scripted = upstreamWith(companies);
    // The switch for sellers adds nobody to these sites.
    const chosen = { ...PEOPLE_SEARCH, workContacts: true };
    expect(await prepare(scripted, chosen)).toEqual({ ...NOTHING_NEW, takenOut: 12 });
    expect((await companiesThatWait(scripted)).sort()).toEqual(
      small.map(({ name }) => name).sort(),
    );
    expect(leftOutIn(scripted)).toEqual([]);
    expect(times(scripted, 'fdb_find_brokers')).toBeLessThan(30);
    expect(scripted.logger.entries).toEqual([]);
  });

  it('stays when nobody can tell its kind, and nothing else is taken out either', async () => {
    const same = Array.from({ length: 51 }, () => ({ name: 'Example', isPeopleSearch: true }));
    const scripted = upstreamWith([...same, { name: 'Example' }]);
    const before = await companiesThatWait(scripted);
    expect(await failureOf(prepare(scripted))).toMatchObject({
      problem: 'not-finished',
      message: expect.stringContaining('fdb_find_brokers') as string,
    });
    expect(times(scripted, 'fdb_skip_brokers')).toBe(0);
    expect(times(scripted, 'fdb_write_letters')).toBe(0);
    expect(await companiesThatWait(scripted)).toEqual(before);
  });

  it.for<readonly [string, unknown]>([
    ['no number', { brokers: [] }],
    ['no list', { matching: 0, brokers: 'MARKER' }],
    ['a company without a list of its requests', { matching: 1, brokers: [{ name: 'MARKER' }] }],
    [
      'a request without its reference',
      { matching: 1, brokers: [{ name: 'x', requests: ['MARKER'] }] },
    ],
  ])('stays when upstream names the companies of a kind with %s', async ([, wrong]) => {
    const scripted = upstreamWith([{ name: 'Example' }], { fdb_find_brokers: answers(wrong) });
    const error = await failureOf(prepare(scripted));
    expect(error).toMatchObject({ problem: 'not-finished' });
    expect(String(error)).not.toContain('MARKER');
    expect(times(scripted, 'fdb_skip_brokers')).toBe(0);
  });

  it('is only what nothing went of: letters and forms, and not what bounced, waits to go again or has a problem', async () => {
    const scripted = upstreamWith([
      { name: 'Letter' },
      { name: 'Form', request: { via: 'form' }, broker: { email: '' } },
      { name: 'Bounced', request: { via: 'form', state: 'form', bounced_to: 'a@example.org' } },
      { name: 'Blocked', request: { via: 'form', state: 'form_blocked' } },
      { name: 'Goes again', request: { sent_at: 1_798_506_841 } },
      { name: 'Went', request: { state: 'sent', sent_at: 1_798_506_841 } },
    ]);
    expect(await prepare(scripted)).toEqual({ ...NOTHING_NEW, takenOut: 2 });
    expect(await companiesThatWait(scripted)).toEqual(['Bounced', 'Blocked', 'Goes again', 'Went']);
    // Upstream is not even asked about the others.
    const asked = scripted.calls.filter(([tool]) => tool === 'fdb_skip_brokers');
    expect(asked.map(([, args]) => args)).toEqual([
      { text: refOf(0) },
      { text: 'Letter', undo: 'yes' },
      { text: refOf(1) },
      { text: 'Form', undo: 'yes' },
    ]);
  });

  it('is not asked about when nothing of that kind can be there', async () => {
    const scripted = upstreamWith([{ name: 'Letter' }]);
    expect(await prepare(scripted, ALL)).toEqual({ ...NOTHING_NEW, takenOut: 0 });
    expect(times(scripted, 'fdb_find_brokers')).toBe(0);
  });

  it('is told to upstream each time, before it writes anything', async () => {
    for (const [workContacts, on] of [
      [true, 'yes'],
      [false, 'no'],
    ] as const) {
      const scripted = upstreamWith([]);
      await prepare(scripted, { ...ALL, workContacts });
      expect(scripted.calls.slice(0, 3)).toEqual([
        ['fdb_import_brokers', {}],
        ['fdb_business', { on }],
        ['fdb_write_letters', { limit: '500', type: '' }],
      ]);
    }
  });

  it.for([
    ['its name', { name: 'Alpha Data' }],
    ['its other name', { name: 'Bravo', alias: 'The ALPHA group' }],
  ] as const)(
    'does not bring back a company that the person left out and that has the name in %s',
    async ([, leftOut]) => {
      const scripted = upstreamWith([{ name: 'Alpha' }, leftOut, { name: 'Charlie' }], {}, [1]);
      expect(await prepare(scripted)).toEqual({ ...NOTHING_NEW, takenOut: 2 });
      expect(leftOutIn(scripted)).toEqual(['made-1', 'made-0']);
      expect(scripted.logger.entries).toEqual([
        {
          level: 'info',
          message: expect.stringContaining('stay left out') as string,
          fields: { companies: 1 },
        },
      ]);
    },
  );

  it('stays with a company that has an answer or a form of another request waiting, which would go too', async () => {
    const scripted = upstreamWith([
      { name: 'Alpha' },
      { name: 'Bravo', request: { state: 'answered', sent_at: 1_700_000_000 } },
    ]);
    scripted.edit((state) => {
      // Upstream asks a company again long after it was done.
      Object.assign(state.requests[refOf(1)] ?? {}, { broker: 'made-0' });
      state.mail.push({ ref: refOf(1), label: 'answer-wants_id', subject: 'Re', body: 'No.' });
    });
    expect(await prepare(scripted)).toEqual({ ...NOTHING_NEW, takenOut: 0 });
    expect(times(scripted, 'fdb_skip_brokers')).toBe(0);
    expect((await recordOf(scripted)).requests).toHaveLength(2);
    expect(scripted.logger.entries).toMatchObject([{ level: 'warn', fields: { letters: 1 } }]);
    // It cannot go all the same.
    expect(await send(scripted, PEOPLE_SEARCH)).toMatchObject({ stopped: 'not-chosen', sent: [] });
    expect(times(scripted, 'fdb_send')).toBe(0);
  });

  it.for<readonly [string, Answers, problem: string]>([
    ['is cut off', stoppedByTheApp, 'not-finished'],
    ['cannot save', says("It failed: [Errno 28] No space left on device: '/MARKER'"), 'disk'],
    [
      'takes back somebody else',
      answers({ brokers: ['MARKER'], skipped_now: false }),
      'not-finished',
    ],
  ])(
    'says in the log that a company can stay left out when upstream %s before it takes it back',
    async ([, wrong, problem]) => {
      const scripted = upstreamWith([{ name: 'Alpha MARKER' }, { name: 'Bravo' }], {
        fdb_skip_brokers: (args, self) =>
          args['undo'] === 'yes' ? wrong(args, self) : skipping(args, self),
      });
      expect(await failureOf(prepare(scripted))).toMatchObject({ problem });
      expect(await companiesThatWait(scripted)).toEqual(['Bravo']);
      const entries = scripted.logger.entries.filter(({ message }) => message.includes('left out'));
      expect(entries).toEqual([
        { level: 'warn', message: expect.any(String) as string, fields: { companies: 1 } },
      ]);
      expect(JSON.stringify(scripted.logger.entries)).not.toContain('MARKER');
    },
  );

  it('does not turn the switch for sellers off while a letter to one may have gone, because upstream would throw it away', async () => {
    const companies = [
      { name: 'Doubtful', broker: { business: true } },
      { name: 'Seller', broker: { business: true } },
      { name: 'Letter' },
    ];
    const kept = asRequestRef(refOf(0));
    for (const [what, takenOut] of [
      [ALL, 1],
      [PEOPLE_SEARCH, 2],
    ] as const) {
      const scripted = upstreamWith(companies);
      expect(await prepare(scripted, { ...what, mayHaveGone: [kept] })).toEqual({
        ...NOTHING_NEW,
        takenOut,
        notTakenOut: [kept],
      });
      expect(times(scripted, 'fdb_business')).toBe(0);
      // With all brokers, upstream would write to sellers now. With these sites it never does.
      const writes = what === ALL ? 0 : 1;
      expect(times(scripted, 'fdb_write_letters')).toBe(writes);
      expect(times(scripted, 'fdb_forms')).toBe(writes);
      expect(times(scripted, 'fdb_chase')).toBe(1);
    }
    // One to anybody else is no reason for that.
    const scripted = upstreamWith(companies.slice(1));
    await prepare(scripted, { ...ALL, mayHaveGone: [asRequestRef(refOf(1))] });
    expect(times(scripted, 'fdb_business')).toBe(1);
    expect(times(scripted, 'fdb_write_letters')).toBe(1);
  });

  it('ends the job when upstream does not take one out as it was told', async () => {
    const scripted = upstreamWith([{ name: 'Alpha' }], {
      fdb_skip_brokers: answers({ set_aside: [] }),
    });
    expect(await failureOf(prepare(scripted))).toMatchObject({
      problem: 'not-finished',
      message: expect.stringContaining('fdb_skip_brokers') as string,
    });
    expect(times(scripted, 'fdb_skip_brokers')).toBe(1);
  });
});

function stoppedByTheApp(): never {
  throw new UpstreamMcpError('cancelled', 'told to stop');
}

describe('[review-approve] a first letter to a company that is not chosen when it would go', () => {
  it('stops the send before the mail server is asked, and says so in the log without a name', async () => {
    const scripted = upstreamWith([
      { name: 'Finder MARKER', isPeopleSearch: true },
      { name: 'MARKER' },
    ]);
    expect(await send(scripted, PEOPLE_SEARCH)).toMatchObject({
      sent: [],
      stopped: 'not-chosen',
      mayHaveGone: 'none',
    });
    expect(times(scripted, 'fdb_send')).toBe(0);
    expect(scripted.mailCheck.asked).toEqual([]);
    expect(scripted.logger.entries).toMatchObject([
      { level: 'warn', message: 'Sending mail stopped', fields: { failure: 'not-chosen' } },
    ]);
    expect(JSON.stringify(scripted.logger.entries)).not.toContain('MARKER');
  });

  it('is one to a seller of work contact details when the switch is off', async () => {
    const seller = { name: 'Seller', broker: { business: true } };
    const scripted = upstreamWith([{ name: 'Letter' }, seller]);
    expect(await send(scripted, ALL)).toMatchObject({ sent: [], stopped: 'not-chosen' });
    expect(await send(scripted, { ...ALL, workContacts: true })).toMatchObject({
      sent: [{ ref: refOf(0) }, { ref: refOf(1) }],
    });
  });

  it('holds back nobody who is chosen, nor a letter that goes again, that only the person sends, or a form', async () => {
    const scripted = upstreamWith([
      { name: 'Finder', isPeopleSearch: true },
      { name: 'Goes again', request: { sent_at: 1_798_506_841 } },
      { name: 'By hand', broker: { unseen: true } },
      { name: 'Form', request: { via: 'form' } },
    ]);
    const result = await send(scripted, PEOPLE_SEARCH);
    expect(result.sent).toEqual([{ ref: refOf(0) }, { ref: refOf(1) }]);
    expect(result).not.toHaveProperty('stopped');
  });

  it('is looked for only while the job is still its own', async () => {
    const scripted = upstreamWith([{ name: 'Finder', isPeopleSearch: true }]);
    let asked = 0;
    const hold = { ...HELD, confirm: () => Promise.resolve((asked += 1) < 2) };
    expect(await send(scripted, PEOPLE_SEARCH, hold)).toMatchObject({ stopped: 'interrupted' });
    expect(scripted.toolsCalled).toEqual(['fdb_status']);
  });
});
