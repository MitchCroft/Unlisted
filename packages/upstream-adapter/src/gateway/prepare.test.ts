import { problemCodeOf, type KeptBack, type PrepareOptions } from '@unlisted/core';
import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { UpstreamMcpError } from '../mcp/index.js';
import {
  answers,
  failureOf,
  person,
  says,
  ScriptedUpstream,
} from './scripted-upstream.test-helper.js';

const NO_REMINDERS = { fdb_chase: answers({ reminders: [], complaints: [] }) };
/** A form that the recorded folder has already. */
const OLD_FORM = { ref: 'req-4c443394' };

/** Tools that write for so many brokers and then have nobody left, and count as upstream does. */
function writingFor(
  brokers: { letters: number; forms: number },
  more: ConstructorParameters<typeof ScriptedUpstream>[1] = {},
): ScriptedUpstream {
  let made = 0;
  const left = { ...brokers };
  const write = (kind: 'letters' | 'forms', limit: string | undefined): { ref: string }[] => {
    const now = Math.min(Number(limit), left[kind]);
    left[kind] -= now;
    return Array.from({ length: now }, () => {
      made += 1;
      return { ref: `req-${made.toString(16).padStart(8, '0')}` };
    });
  };
  const forms: { ref: string }[] = [OLD_FORM];
  return new ScriptedUpstream(onTestFinished, {
    ...NO_REMINDERS,
    fdb_write_letters: ({ limit }) => ({ ok: true, value: { letters: write('letters', limit) } }),
    fdb_forms: ({ limit }) => {
      forms.push(...write('forms', limit));
      return { ok: true, value: { forms } };
    },
    ...more,
  });
}

/** Upstream waits for a server that never answers, and is stopped. */
const stopped = (failure: 'timeout' | 'stopped' | 'cancelled') => (): never => {
  throw new UpstreamMcpError(failure, 'MARKER');
};

const callsOf = ({ calls }: ScriptedUpstream, tool: string): object[] =>
  calls.filter(([name]) => name === tool).map(([, args]) => args);

describe('[job-cycle] prepare', () => {
  it('fetches the list first, and then writes in parts as large as upstream allows', async () => {
    const upstream = writingFor({ letters: 1_203, forms: 501 });
    expect(
      await upstream.gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [] },
        NEVER_STOPS,
      ),
    ).toEqual({
      letters: 1_203,
      forms: 501,
      reminders: 0,
      takenOut: 0,
      notTakenOut: [],
    });
    expect(upstream.jobs).toBe(1);
    expect(upstream.calls[0]).toEqual(['fdb_import_brokers', {}]);
    const part = { limit: '500', type: '' };
    expect(callsOf(upstream, 'fdb_write_letters')).toEqual([part, part, part]);
    expect(callsOf(upstream, 'fdb_forms')).toEqual([part, part]);
    expect(upstream.calls.at(-1)).toEqual(['fdb_chase', {}]);
    // A public registry can be slow to answer, or not answer at all.
    expect(upstream.timeouts.get('fdb_import_brokers')).toBeGreaterThan(4 * 60_000);
  });

  it('writes in smaller parts for somebody who wants to know how many are there', async () => {
    const upstream = writingFor({ letters: 120, forms: 3 });
    const heard: number[] = [];
    const chosen = { brokers: 'all', workContacts: false, mayHaveGone: [] } as const;
    expect(
      await upstream.gateway.prepare(person, chosen, NEVER_STOPS, (count) => heard.push(count)),
    ).toMatchObject({ letters: 120, forms: 3 });
    const part = { limit: '50', type: '' };
    expect(callsOf(upstream, 'fdb_write_letters')).toEqual([part, part, part]);
    expect(callsOf(upstream, 'fdb_forms')).toEqual([{ limit: '500', type: '' }]);
    expect(heard).toEqual([50, 100, 120]);
  });

  it('says nothing when there is no letter to write', async () => {
    const upstream = writingFor({ letters: 0, forms: 3 });
    const heard: number[] = [];
    const chosen = { brokers: 'all', workContacts: false, mayHaveGone: [] } as const;
    await upstream.gateway.prepare(person, chosen, NEVER_STOPS, (count) => heard.push(count));
    expect(heard).toEqual([]);
  });

  it('stops at the numbers it was given, and passes on which brokers', async () => {
    // What waits in the recorded folder is for one of these too.
    const requests = [{ ref: 'req-c6348835' }, OLD_FORM];
    const upstream = writingFor(
      { letters: 2_000, forms: 2_000 },
      { fdb_find_brokers: answers({ matching: 1, brokers: [{ requests }] }) },
    );
    expect(
      await upstream.gateway.prepare(
        person,
        {
          brokers: 'people-search',
          workContacts: false,
          mayHaveGone: [],
          letters: 700,
          forms: 500,
        },
        NEVER_STOPS,
      ),
    ).toEqual({ letters: 700, forms: 500, reminders: 0, takenOut: 0, notTakenOut: [] });
    const type = 'people-search';
    expect(callsOf(upstream, 'fdb_write_letters')).toEqual([
      { limit: '500', type },
      { limit: '200', type },
    ]);
    expect(callsOf(upstream, 'fdb_forms')).toEqual([{ limit: '500', type }]);
  });

  it.each<Pick<PrepareOptions, 'letters' | 'forms'>>([
    { letters: -1 },
    { letters: 1.5 },
    { letters: NaN },
    { forms: -1 },
  ])('starts nothing for a number that is none: %o', async (wrong) => {
    const upstream = writingFor({ letters: 1, forms: 1 });
    await expect(
      upstream.gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [], ...wrong },
        NEVER_STOPS,
      ),
    ).rejects.toMatchObject({ name: 'UpstreamError', problem: 'refused' });
    expect(upstream.jobs).toBe(0);
  });

  // No release does this. Without a limit, the job would go on until it is told to stop.
  it.each([
    ['fdb_write_letters', { letters: Infinity, forms: 0 }],
    ['fdb_forms', { letters: 0, forms: Infinity }],
  ])(
    'gives up when %s goes on for more brokers than there are, and says so',
    async (tool, brokers) => {
      const upstream = writingFor(brokers);
      const error = await failureOf(
        upstream.gateway.prepare(
          person,
          { brokers: 'all', workContacts: false, mayHaveGone: [] },
          NEVER_STOPS,
        ),
      );
      expect(error).toMatchObject({
        name: 'UpstreamError',
        problem: 'not-finished',
        message: expect.stringContaining(`20 calls to ${tool}`) as string,
      });
      expect(callsOf(upstream, tool)).toHaveLength(20);
    },
  );

  it.each<readonly [string, wrong: unknown]>([
    ['fdb_import_brokers', 'MARKER'],
    ['fdb_business', { written_to: 'MARKER' }],
    // With the switch off, this is not what it was told.
    ['fdb_business', { written_to: true }],
    ['fdb_write_letters', { letters: 'MARKER' }],
    ['fdb_forms', { forms: [{ broker: 'MARKER' }] }],
    ['fdb_chase', { reminders: undefined }],
  ])('is not-finished when %s answers something else, and names it', async (tool, wrong) => {
    const upstream = new ScriptedUpstream(onTestFinished, {
      ...NO_REMINDERS,
      fdb_write_letters: answers({ letters: [] }),
      fdb_forms: answers({ forms: [] }),
      [tool]: answers(wrong),
    });
    const error = await failureOf(
      upstream.gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [] },
        NEVER_STOPS,
      ),
    );
    expect(error).toMatchObject({ name: 'UpstreamError', problem: 'not-finished' });
    expect(String(error)).toContain(tool);
    expect(String(error)).not.toContain('MARKER');
  });

  it('writes nothing when the list cannot be brought up to date', async () => {
    const upstream = new ScriptedUpstream(onTestFinished, {
      fdb_import_brokers: says("It failed: [Errno 28] No space left on device: '/MARKER'"),
    });
    const error = await failureOf(
      upstream.gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [] },
        NEVER_STOPS,
      ),
    );
    expect(error).toMatchObject({ problem: 'disk' });
    expect(String(error)).not.toContain('MARKER');
    expect(upstream.calls).toHaveLength(1);
  });
});

describe('[schedule] writeReminders', () => {
  const NOW = new Date('2027-03-01T09:00:00Z');
  const reminded = { fdb_chase: answers({ reminders: [{ ref: 'req-4c443394' }], complaints: [] }) };
  /** One letter went, and the time for an answer is over on this day. */
  const dueOn = (day: string): ScriptedUpstream => {
    const upstream = new ScriptedUpstream(onTestFinished, {
      fdb_status: answers({}),
      ...reminded,
    });
    const seconds = (at: string): number => Date.parse(at) / 1000;
    upstream.edit(({ requests }) => {
      for (const request of Object.values(requests)) request['reminded'] = 1;
      const [first] = Object.values(requests);
      if (first === undefined) throw new Error('No request in the recorded folder');
      const times = { sent_at: seconds('2027-01-02T09:00:00Z'), due_at: seconds(day) };
      Object.assign(first, { state: 'sent', reminded: 0, channel: 'email', ...times });
    });
    return upstream;
  };
  const keptBack: KeptBack = { requests: new Map(), damaged: [] };
  const write = ({ gateway }: ScriptedUpstream) =>
    gateway.writeReminders(person, { keptBack, now: NOW }, NEVER_STOPS);

  it('asks for the reminders when one is due, and never for the list or for letters', async () => {
    const upstream = dueOn('2027-02-28T09:00:00Z');
    await write(upstream);
    expect(upstream.toolsCalled).toEqual(['fdb_status', 'fdb_chase']);
  });

  it('does not ask for them when none is due, or the history would grow each day', async () => {
    const upstream = dueOn('2027-03-02T09:00:00Z');
    expect(await write(upstream)).toEqual({ reminders: 0 });
    expect(upstream.toolsCalled).toEqual(['fdb_status']);
  });
});

describe('[contract-tests] prepare when the public registry does not answer', () => {
  const MINUTE = 60_000;
  const EVERYONE = { brokers: 'all', workContacts: false, mayHaveGone: [] } as const;
  const namesOf = ({ calls }: ScriptedUpstream): string[] => calls.map(([tool]) => tool);
  const SILENT = { fdb_import_brokers: stopped('timeout') };

  it('goes on in a new process, without asking for a new list, when the person has one', async () => {
    const upstream = writingFor({ letters: 3, forms: 2 }, SILENT);
    expect(await upstream.gateway.prepare(person, EVERYONE, NEVER_STOPS)).toEqual({
      letters: 3,
      forms: 2,
      reminders: 0,
      takenOut: 0,
      notTakenOut: [],
    });
    expect(upstream.jobs).toBe(2);
    expect(namesOf(upstream)).toEqual([
      'fdb_import_brokers',
      // Brings a list from before an update up to date, for which upstream has to ask as well.
      'fdb_status',
      'fdb_business',
      'fdb_write_letters',
      'fdb_forms',
      'fdb_chase',
    ]);
    expect(upstream.timeouts.get('fdb_import_brokers')).toBe(5 * MINUTE);
    expect(upstream.timeouts.get('fdb_status')).toBe(15 * MINUTE);
  });

  it.each([
    ['none', {}],
    ['only brokers that they added themselves', { 'me-0a1b2c3d': { name: 'Synthetic' } }],
  ])('gives the call more time, and does not go on, when the person has %s', async (_, brokers) => {
    const upstream = writingFor({ letters: 3, forms: 2 }, SILENT);
    upstream.edit((state) => Object.assign(state, { brokers, requests: {}, mail: [] }));
    const error = await failureOf(upstream.gateway.prepare(person, EVERYONE, NEVER_STOPS));
    expect(error).toMatchObject({
      name: 'UpstreamError',
      problem: 'not-finished',
      message: expect.stringMatching(/15 minutes.*cppa\.ca\.gov/) as string,
    });
    expect(problemCodeOf(error)).toBe('BROKERS-01');
    expect(String(error)).not.toContain('goes on');
    expect(namesOf(upstream)).toEqual(['fdb_import_brokers']);
    expect(upstream.timeouts.get('fdb_import_brokers')).toBe(15 * MINUTE);
  });

  it('writes nothing when upstream cannot go on without the registry either', async () => {
    const upstream = writingFor(
      { letters: 3, forms: 2 },
      { ...SILENT, fdb_status: stopped('timeout') },
    );
    const error = await failureOf(upstream.gateway.prepare(person, EVERYONE, NEVER_STOPS));
    expect(error).toMatchObject({
      problem: 'not-finished',
      message: expect.stringMatching(/15 minutes.*cppa\.ca\.gov/) as string,
    });
    expect(problemCodeOf(error)).toBe('BROKERS-01');
    expect(String(error)).not.toContain('goes on');
    expect(namesOf(upstream)).toEqual(['fdb_import_brokers', 'fdb_status']);
  });

  it.each([
    ['is told to stop', stopped('cancelled')],
    ['stops by itself', stopped('stopped')],
    ['cannot save', says("It failed: [Errno 28] No space left on device: '/MARKER'")],
    ['answers something else', answers('MARKER')],
  ])('does not try again when upstream %s', async (_, wrong) => {
    const upstream = writingFor({ letters: 3, forms: 2 }, { fdb_import_brokers: wrong });
    const error = await failureOf(upstream.gateway.prepare(person, EVERYONE, NEVER_STOPS));
    expect(error).toMatchObject({ name: 'UpstreamError' });
    expect(problemCodeOf(error)).toBe('APP-01');
    expect(upstream.jobs).toBe(1);
    expect(upstream.calls).toHaveLength(1);
  });

  // By then letters are written, and a second try would not know which.
  it('does not try again when a later call takes too long', async () => {
    const upstream = writingFor({ letters: 3, forms: 2 }, { fdb_forms: stopped('timeout') });
    const error = await failureOf(upstream.gateway.prepare(person, EVERYONE, NEVER_STOPS));
    expect(error).toMatchObject({ problem: 'not-finished' });
    expect(problemCodeOf(error)).toBe('APP-01');
    expect(upstream.jobs).toBe(1);
  });

  /** What upstream says where its list came from, when no registry gave it. */
  const ITS_OWN_LIST = 'the list shipped with this tool';
  const WENT_ON = {
    level: 'warn',
    message: 'Letters are written from the list of companies that is there, without a newer one',
    fields: {
      reason: expect.stringMatching(
        /5 minutes in fdb_import_brokers.*cppa\.ca\.gov.*goes on with the list that is there/,
      ) as string,
      problemCode: 'BROKERS-01',
    },
  };

  it('[logging] has one warning with its code when it goes on without an answer, and no failure', async () => {
    const upstream = writingFor({ letters: 3, forms: 2 }, SILENT);
    upstream.edit((state) => Object.assign(state, { profile: { name: 'MARKER' } }));
    await upstream.gateway.prepare(person, EVERYONE, NEVER_STOPS);
    expect(upstream.logger.entries).toEqual([WENT_ON]);
    for (const personal of ['MARKER', person, upstream.home]) {
      expect(upstream.logger.contains(personal)).toBe(false);
    }
  });

  it('[logging] says that the list that came with the app was used, in its own words', async () => {
    const upstream = writingFor(
      { letters: 3, forms: 2 },
      { fdb_import_brokers: answers({ in_registry: 3, from: ITS_OWN_LIST, note: 'MARKER' }) },
    );
    await upstream.gateway.prepare(person, EVERYONE, NEVER_STOPS);
    expect(upstream.logger.entries).toEqual([
      {
        level: 'info',
        message:
          'The public registry gave no list of companies, so the one that came with the app is used',
        fields: {},
      },
    ]);
    expect(upstream.jobs).toBe(1);
  });

  it.each([
    'the live registry and the list shipped with this tool',
    // For a person in a place for which upstream asks no registry.
    'reviewed regional coverage',
    'MARKER',
    undefined,
    7,
  ])('[logging] says nothing when the list is from: %s', async (from) => {
    const upstream = writingFor(
      { letters: 3, forms: 2 },
      { fdb_import_brokers: answers({ in_registry: 3, from }) },
    );
    await upstream.gateway.prepare(person, EVERYONE, NEVER_STOPS);
    expect(upstream.logger.entries).toEqual([]);
  });
});
