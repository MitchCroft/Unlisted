import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  asPersonId,
  PersonFolderError,
  UpstreamError,
  type OpenFolderOptions,
  type PersonProfile,
  type StopSignal,
} from '@unlisted/core';
import {
  FakeMailCheck,
  FakeTimers,
  NEVER_STOPS,
  peopleWhoAgreed,
  RecordingLogger,
  RecordingRuns,
} from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERY_JOB, EVERY_METHOD } from './gateway/every-method.test-helper.js';
import { stubUpstreamGateway } from './gateway/stub.js';
import type { JobEnvironmentInput } from './job-environment.js';
import { UpstreamMcpError, type ToolArguments, type ToolResult } from './mcp/index.js';
import { fixtureText } from './state/fixtures.test-helper.js';
import { SubprocessUpstreamGateway } from './subprocess-upstream-gateway.js';
import { mailServersOnLoopback } from './mail-servers.test-helper.js';

const person = asPersonId('11111111-1111-4111-8111-111111111111');
const PROFILE: PersonProfile = { name: 'Zoë', email: 'zoe@example.org', place: 'australia' };
const gone = (): PersonFolderError => new PersonFolderError('missing', 'It is gone', 'this-person');

let home: string;
let opened: number;
/** How each of them was asked for. */
let asked: (OpenFolderOptions | undefined)[];
let runs: RecordingRuns;
let jobs: JobEnvironmentInput[];
let signals: StopSignal[];
let calls: { tool: string; args: ToolArguments | undefined }[];
let answer: () => Promise<ToolResult>;
let open: () => Promise<string>;
/** The process of upstream ends. */
let whenEnded: () => void;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-gateway-')));
  opened = 0;
  asked = [];
  runs = new RecordingRuns();
  jobs = [];
  signals = [];
  calls = [];
  answer = () => Promise.resolve({ ok: true, value: {} });
  open = () => Promise.resolve(home);
  whenEnded = () => undefined;
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const gateway = (mailCertificates = '/dev/null'): SubprocessUpstreamGateway =>
  new SubprocessUpstreamGateway({
    folders: {
      open: (personId, options) => {
        expect(personId).toBe(person);
        opened += 1;
        asked.push(options);
        return open();
      },
    },
    client: {
      withSession: async (job, work, stop) => {
        jobs.push(job);
        signals.push(stop);
        try {
          return await work({
            listTools: () => Promise.resolve([]),
            callTool: (tool, args) => {
              calls.push({ tool, args });
              return answer();
            },
            interrupt: () => false,
          });
        } finally {
          whenEnded();
        }
      },
    },
    inherited: { PATH: '/usr/bin' },
    runs,
    logger: new RecordingLogger(),
    mailCertificates,
    mailServers: mailServersOnLoopback(),
    mailCheck: new FakeMailCheck(),
    people: peopleWhoAgreed(person),
    timers: new FakeTimers(),
  });

async function failureOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

describe('[isolation-rule-5] the certificates for mail servers', () => {
  it('have to have an absolute path, because jobs run in the folder of a person', () => {
    expect(() => gateway('ca.pem')).toThrow('must be an absolute path');
  });
});

describe('[isolation-rule-1] the folder of the real gateway', () => {
  it.each(EVERY_METHOD)(
    'is asked for before %s, which starts nothing without it',
    async (_method, call) => {
      open = () => Promise.reject(gone());
      await expect(call(gateway(), person)).rejects.toEqual(gone());
      expect(opened).toBe(1);
      expect(jobs).toEqual([]);
    },
  );

  it.each(EVERY_METHOD)('is asked for again each time by %s', async (_method, call) => {
    const same = gateway();
    await failureOf(call(same, person));
    const first = opened;
    expect(first).toBeGreaterThan(0);
    open = () => Promise.reject(gone());
    await expect(call(same, person)).rejects.toEqual(gone());
    expect(opened).toBe(first + 1);
  });

  it('that goes away while its record is read is not taken for a new person', async () => {
    open = () => {
      if (opened === 1)
        return Promise.resolve(home).finally(() => {
          rmSync(home, { recursive: true });
        });
      return Promise.reject(gone());
    };
    await expect(gateway().readRecord(person)).rejects.toEqual(gone());
  });

  it('that goes away with a damaged record in it is reported as gone', async () => {
    writeFileSync(join(home, 'state.json'), '{');
    open = () => (opened === 1 ? Promise.resolve(home) : Promise.reject(gone()));
    await expect(gateway().readRecord(person)).rejects.toEqual(gone());
  });

  it('that goes away before upstream starts is reported as gone', async () => {
    answer = () => Promise.reject(new UpstreamMcpError('folder', 'not there'));
    open = () => (opened === 1 ? Promise.resolve(home) : Promise.reject(gone()));
    await expect(gateway().setProfile(person, PROFILE, NEVER_STOPS)).rejects.toEqual(gone());
  });
});

describe('[upstream-contract] setProfile starts one job', () => {
  it('in the person’s folder, without any mail setting', async () => {
    await gateway().setProfile(
      person,
      {
        ...PROFILE,
        otherEmails: ['a@example.org', 'b@example.org'],
        replyOnly: true,
        city: 'Hobart',
      },
      NEVER_STOPS,
    );
    expect(jobs).toEqual([{ home, mail: {}, inherited: { PATH: '/usr/bin' } }]);
    expect(calls).toEqual([
      {
        tool: 'fdb_setup',
        args: {
          name: 'Zoë',
          email: 'zoe@example.org',
          email2: 'a@example.org, b@example.org',
          reply_only: 'yes',
          city: 'Hobart',
          region: '',
          country: '',
          place: 'australia',
        },
      },
    ]);
  });

  it.each([
    ['refused', 'That does not look like an email address: marker@example.org'],
    ['busy', 'Another run of this tool is still working (a marker). Nothing was changed.'],
    [
      'unreadable-record',
      'Your record of what was sent cannot be read: /marker/state.json is damaged.',
    ],
    ['unreadable-record', 'Expected a regular file with no links at /marker/state.json'],
    ['disk', "It failed: [Errno 28] No space left on device: '/marker'"],
    ['disk', "It failed: [Errno 122] Disk quota exceeded: '/marker'"],
    ['disk', "It failed: [Errno 30] Read-only file system: '/marker'"],
    ['not-finished', "It failed: 'marker'"],
  ])('gives %s for its answer "%s", without the words', async (problem, reason) => {
    answer = () => Promise.resolve({ ok: false, reason });
    const error = await failureOf(gateway().setProfile(person, PROFILE, NEVER_STOPS));
    expect(error).toBeInstanceOf(UpstreamError);
    expect(error).toMatchObject({ problem });
    expect(String(error)).not.toMatch(/marker/);
    expect(error).not.toHaveProperty('cause');
  });

  // `set-profile.test.ts` has the one that is left out, `timeout`.
  it.each(['folder', 'start', 'stopped', 'protocol', 'cancelled'] as const)(
    'gives not-finished when the process fails (%s)',
    async (failure) => {
      answer = () => Promise.reject(new UpstreamMcpError(failure, 'What went wrong'));
      const error = await failureOf(gateway().setProfile(person, PROFILE, NEVER_STOPS));
      expect(error).toBeInstanceOf(UpstreamError);
      expect(error).toMatchObject({ problem: 'not-finished' });
      expect(String(error)).toContain('What went wrong');
    },
  );

  it.each(['a@example.org,b@example.org', ' '])(
    'not at all when "%s" is one of the other addresses',
    async (address) => {
      const error = await failureOf(
        gateway().setProfile(
          person,
          { ...PROFILE, otherEmails: ['c@example.org', address] },
          NEVER_STOPS,
        ),
      );
      expect(error).toMatchObject({ problem: 'refused' });
      expect(String(error)).not.toContain('example');
      expect(jobs).toEqual([]);
    },
  );

  it('with the signal it was given', async () => {
    const stop = new AbortController().signal;
    await gateway().setProfile(person, PROFILE, stop);
    expect(signals).toEqual([stop]);
    expect(signals[0]).toBe(stop);
  });

  // Upstream starts over from these as for a new person, and would write to every broker again.
  it.each<readonly [string, Readonly<Record<string, string>>]>([
    ['is damaged', { 'state.json': '{"requests":{' }],
    ['has no requests', { 'state.json': '{"profile":null,"brokers":{}}' }],
    ['is gone, and only the copy of an earlier save is there', { 'state.bak': '{}' }],
  ])('not at all when the record %s', async (_what, files) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text);
    const refused = { problem: 'unreadable-record' };
    await expect(gateway().setProfile(person, PROFILE, NEVER_STOPS)).rejects.toMatchObject(refused);
    expect(jobs).toEqual([]);
    expect(readdirSync(home)).toEqual(Object.keys(files));

    // Unless the folder itself is gone since.
    open = () => (opened === 3 ? Promise.resolve(home) : Promise.reject(gone()));
    await expect(gateway().setProfile(person, PROFILE, NEVER_STOPS)).rejects.toEqual(gone());
    expect(jobs).toEqual([]);
  });

  it('passes on an error that is not about upstream', async () => {
    answer = () => Promise.reject(new TypeError('A mistake in the app'));
    await expect(gateway().setProfile(person, PROFILE, NEVER_STOPS)).rejects.toThrow(TypeError);
  });
});

describe('[isolation-rule-7] each call of upstream', () => {
  const file = (): string => join(home, 'state.json');
  const fingerprint = async (): Promise<string | undefined> =>
    (await gateway().readRecord(person)).fingerprint;

  it.each(EVERY_JOB)(
    'that %s makes is told with the record before and after it',
    async (_method, call) => {
      writeFileSync(file(), fixtureText('v1228'));
      let on = await fingerprint();
      const expected: unknown[] = [];
      answer = async () => {
        expect(runs.events).toEqual([...expected, { starts: person, on }]);
        writeFileSync(file(), `${fixtureText('v1228')}${' '.repeat(calls.length)}`);
        const left = await fingerprint();
        expect(left).not.toBe(on);
        expected.push({ starts: person, on }, { ended: person, fingerprint: left });
        on = left;
        return { ok: true, value: {} };
      };
      await failureOf(call(gateway(), person));
      expect(runs.events).toEqual(expected);
      expect(expected).toHaveLength(2 * calls.length);
    },
  );

  it('is told also when upstream refuses, and for a new person', async () => {
    answer = () => Promise.resolve({ ok: false, reason: 'No' });
    await expect(gateway().setProfile(person, PROFILE, NEVER_STOPS)).rejects.toThrow();
    expect(runs.events).toEqual([
      { starts: person, on: undefined },
      { ended: person, fingerprint: undefined },
    ]);
  });

  it('is not made when that is refused, and nothing is told of it', async () => {
    const refusal = new Error('Not on this record');
    runs.starts = () => {
      throw refusal;
    };
    await expect(gateway().setProfile(person, PROFILE, NEVER_STOPS)).rejects.toBe(refusal);
    expect(calls).toEqual([]);
    expect(runs.events).toEqual([]);
  });

  it('that is cut off is told once the process has ended, which can write until then', async () => {
    writeFileSync(file(), fixtureText('v1228'));
    const on = await fingerprint();
    answer = () => Promise.reject(new UpstreamMcpError('cancelled', 'cut off'));
    whenEnded = () => {
      expect(runs.events).toEqual([{ starts: person, on }]);
      writeFileSync(file(), `${fixtureText('v1228')} `);
    };
    await expect(gateway().setProfile(person, PROFILE, NEVER_STOPS)).rejects.toThrow('cut off');
    const left = await fingerprint();
    expect(left).not.toBe(on);
    expect(runs.events).toEqual([
      { starts: person, on },
      { ended: person, fingerprint: left },
    ]);
  });

  it('gives its result also when the record cannot be read after it', async () => {
    writeFileSync(file(), fixtureText('v1228'));
    answer = () => {
      writeFileSync(file(), '{');
      return Promise.resolve({ ok: true, value: {} });
    };
    await gateway().setProfile(person, PROFILE, NEVER_STOPS);
    expect(runs.events).toMatchObject([
      { starts: person },
      { ended: person, error: { problem: 'unreadable-record' } },
    ]);
  });

  it('asks the database for the folder only before the first one', async () => {
    writeFileSync(file(), fixtureText('v1228'));
    await gateway().setProfile(person, PROFILE, NEVER_STOPS);
    expect(asked.length).toBeGreaterThan(2);
    expect(asked).toEqual([undefined, ...asked.slice(1).map(() => ({ again: true }))]);
  });

  it('looks at the folder too, and is not made when that is no longer safe', async () => {
    const unsafe = new PersonFolderError('unsafe', 'It is a link', 'this-person');
    open = () => (opened === 1 ? Promise.resolve(home) : Promise.reject(unsafe));
    writeFileSync(file(), fixtureText('v1228'));
    await expect(gateway().setProfile(person, PROFILE, NEVER_STOPS)).rejects.toBe(unsafe);
    expect(calls).toEqual([]);
  });

  it('does not take what is in an unsafe folder for what upstream left', async () => {
    const unsafe = new PersonFolderError('unsafe', 'It is a link', 'this-person');
    open = () => (calls.length === 0 ? Promise.resolve(home) : Promise.reject(unsafe));
    writeFileSync(file(), fixtureText('v1228'));
    await failureOf(gateway().setProfile(person, PROFILE, NEVER_STOPS));
    expect(runs.events.at(-1)).toEqual({ ended: person, error: unsafe });
  });
});

describe('[state-contract] readRecord', () => {
  it('starts nothing, changes nothing, and gives nothing about the folder', async () => {
    writeFileSync(join(home, 'state.json'), fixtureText('v1228'));
    const record = await gateway().readRecord(person);
    expect(record.requests).toHaveLength(16);
    expect(record.waiting).toHaveLength(4);
    expect(record.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(record)).not.toMatch(/outbox|\/mnt/);
    expect(jobs).toEqual([]);
    expect(readdirSync(home)).toEqual(['state.json']);
  });

  it('refuses a damaged record, and names neither the person nor the folder', async () => {
    writeFileSync(join(home, 'state.json'), '{"profile": {"name": "Zoë');
    const error = await failureOf(gateway().readRecord(person));
    expect(error).toMatchObject({ problem: 'unreadable-record' });
    expect(error).toBeInstanceOf(UpstreamError);
    expect(String(error)).not.toMatch(/Zoë|unlisted-gateway|11111111/);
  });

  it('is refused by a folder in place of the record', async () => {
    mkdirSync(join(home, 'state.json'));
    await expect(gateway().readRecord(person)).rejects.toMatchObject({
      problem: 'unreadable-record',
    });
  });
});

describe('[isolation-rule-1] the stub that the server has until the gateway is wired in', () => {
  it.each(EVERY_METHOD)('refuses %s', async (_method, call) => {
    await expect(call(stubUpstreamGateway(), person)).rejects.toThrow('not implemented yet');
  });
});
