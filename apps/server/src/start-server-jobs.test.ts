import { once } from 'node:events';
import { connect } from 'node:net';
import {
  asAccountId,
  asJobId,
  asPersonId,
  asRequestRef,
  asSendId,
  connectionFingerprint,
  consentFingerprint,
  CredentialStore,
  fingerprintOf,
  JOB_KINDS,
  PersonFolderError,
  KeptBackReminders,
  LINK_PURPOSES,
  RemindersWait,
  Sendings,
  SESSION_ADDRESS,
  whatToAct,
  whyJobFailed,
  type Account,
  type Actor,
  type JobKind,
  type LetterInDoubt,
  type Overview,
  type PeopleOnHold,
  type PersonId,
} from '@unlisted/core';
import {
  FakeClock,
  FakeEventRepository,
  FakeMailCheck,
  FakeNameLookup,
  FakeNtfyServer,
  FakePersonFolders,
  FakeReplyTextReader,
  FakeRecordSizes,
  FakeTimers,
  FakeUpstreamGateway,
  RecordingLogger,
  SignInSetup,
} from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as App from './app.js';
import { RandomUuidGenerator, type OpenRepositories } from './compose.js';
import { loadConfig, type AppConfig, type Environment } from './config.js';
import { fakeRepositories } from './fake-repositories.test-helper.js';
import { NodeTextHash } from './infrastructure/node-text-hash.js';
import { as, signedInByHeader } from './test-support.js';
import { Worker } from './worker/worker.js';
import type { StartCheck } from './start-check/start-check.js';
import type { ServerGateway } from './worker/writing-gateway.js';
import { startServer, type RunningServer, type ServerParts } from './start-server.js';

/** All data is synthetic. */
const owner: Actor = {
  accountId: asAccountId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9b01'),
  role: 'user',
};
const admin: Actor = {
  accountId: asAccountId('0c6d3b1e-5f0a-4b7e-9d53-0000000000ad'),
  role: 'admin',
};
const ann = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');
const POLL_MS = 2_000;

/** Is called when the web framework closes. */
const onClose = vi.hoisted(() => vi.fn<() => Promise<void>>());
/** What the web framework was given last. */
const given = vi.hoisted(() => ({
  onHold: undefined as PeopleOnHold | undefined,
  startCheck: undefined as StartCheck | undefined,
}));
vi.mock('./app.js', async (importOriginal) => {
  const real = await importOriginal<typeof App>();
  const buildApp: typeof real.buildApp = (...parts) => {
    given.onHold = parts[1]?.onHold;
    given.startCheck = parts[1]?.startCheck;
    const app = real.buildApp(...parts);
    app.addHook('onClose', () => onClose());
    return app;
  };
  return { ...real, buildApp };
});
beforeEach(() => {
  onClose.mockReset().mockResolvedValue();
});

const undo: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const step of undo.splice(0)) await step();
});

/** What an admin sees of the settings after a start. */
async function checkAfter(start: () => Promise<RunningServer>) {
  await start();
  const answer = await given.startCheck?.look(admin, 'http://localhost:3000');
  if (answer === undefined) throw new Error('Expected the check for admins');
  return answer.points;
}

/** Ann, whose folder is not there yet, and everything around the server in memory. */
async function world(settings: Environment = {}) {
  const steps: string[] = [];
  const signIn = new SignInSetup();
  const setOwner = (status: Account['status']): void => {
    const { accountId: id, role } = owner;
    signIn.data.accounts.set(id, {
      ...{ id, role, status, displayName: 'Ann', email: 'a@example.org' },
      addressKnownBy: 'operator',
    });
    repositories.people.setActive(id, status === 'active');
  };
  const repositories = fakeRepositories(() => {
    steps.push('the database is closed');
    return Promise.resolve();
  }, signIn);
  setOwner('active');
  const accounts = [owner, admin];
  const events = new FakeEventRepository(repositories.accessRepository, accounts).addPerson(ann);
  const { pastedAnswers } = repositories;
  const database: OpenRepositories = { ...repositories, events };
  await database.people.add({
    id: ann,
    owner: owner.accountId,
    displayName: 'Ann',
    startingSet: 'all',
    workContacts: false,
    reviewMode: 'every_batch',
    profile: { name: 'Ann', email: 'ann@example.org', place: 'uk' },
    consent: undefined,
  });
  const clock = new FakeClock();
  const [upstream, timers, logger] = [
    new FakeUpstreamGateway(undefined, clock),
    new FakeTimers(),
    new RecordingLogger(),
  ];
  const folders = new FakePersonFolders(database.knownPeople);
  const recordSizes = new FakeRecordSizes();
  const [mailCheck, reader] = [new FakeMailCheck(), new FakeReplyTextReader()];
  const config: AppConfig = {
    ...loadConfig({
      BASE_URL: 'http://localhost:3000',
      DATA_ROOT: '/made-up-folder',
      SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
      ...settings,
    }),
    // Any free port. Only tests can ask for that: the setting does not take it.
    port: 0,
  };
  const parts: ServerParts = {
    clock,
    timers,
    logger,
    alwaysLogger: logger,
    names: new FakeNameLookup()
      .set('smtp.example.org', ['198.17.0.1'])
      .set('imap.example.org', ['198.17.0.2']),
    showSetupCode: () => undefined,
    // As in the app, because the audit trail takes no others.
    ids: new RandomUuidGenerator(),
    appVersion: '0.0.0-test',
    openDatabase: () => Promise.resolve(database),
    findJobLimits: () => Promise.resolve({ kind: 'full' }),
    checkUpstream: () => Promise.resolve(),
    createFolders: () => folders,
    // The real one asks the disk, and these timers do not wait for that.
    recordSizes,
    createGateway: ({ runs }) => {
      /** Tells of each call, as the real one does, so that the check of the records knows what is left. */
      const telling = async <T>(personId: PersonId, call: () => Promise<T>): Promise<T> => {
        runs.starts(personId, (await upstream.readRecord(personId)).fingerprint);
        try {
          return await call();
        } finally {
          runs.ended(personId, await upstream.readRecord(personId));
        }
      };
      // With all the other methods too, so that a job that sends would be noticed here.
      return Object.assign(Object.create(upstream) as FakeUpstreamGateway, {
        setProfile: (id, ...rest) => telling(id, () => upstream.setProfile(id, ...rest)),
        prepare: (id, ...rest) => telling(id, () => upstream.prepare(id, ...rest)),
        writeReminders: (id, ...rest) => telling(id, () => upstream.writeReminders(id, ...rest)),
        setAside: (id, ...rest) => telling(id, () => upstream.setAside(id, ...rest)),
        markSent: (id, ...rest) => telling(id, () => upstream.markSent(id, ...rest)),
        sendQueued: (id, ...rest) => telling(id, () => upstream.sendQueued(id, ...rest)),
        readReplies: (id, ...rest) => telling(id, () => upstream.readReplies(id, ...rest)),
        reportForm: (id, ...rest) => telling(id, () => upstream.reportForm(id, ...rest)),
        addReply: (id, ...rest) => telling(id, () => upstream.addReply(id, ...rest)),
        listForms: (id, ...rest) => upstream.listForms(id, ...rest),
        readRecord: (id) => upstream.readRecord(id),
      } satisfies ServerGateway);
    },
    createMailboxTester: () => ({ mailCheck, reader }),
    createReplyReader: () => reader,
    stopLimits: { requestsMs: 100, closeMs: 100 },
  };
  const start = async (its = parts): Promise<RunningServer> => {
    const server = await startServer(config, its);
    let stopped: Promise<void> | undefined;
    const stop = () => (stopped ??= server.stop());
    undo.push(() => stop().catch(() => undefined));
    return { ...server, stop };
  };
  let queued = 0;
  /** Goes past the limits for a request. */
  const queue = async (kind: JobKind, personId: PersonId = ann) => {
    const id = asJobId(`job-${String((queued += 1))}`);
    const [requestedBy, createdAt] = [owner.accountId, new Date(queued)];
    await database.jobRepository.add({ id, personId, kind, arguments: {}, requestedBy, createdAt });
    return async () => (await database.jobRepository.find(personId, id))?.state;
  };
  /** What Ann's owner finds in the message centre, as kind and lists. */
  const messages = async (): Promise<unknown[]> => {
    const wanted = { onlyUnread: false, after: undefined, atMost: 10 };
    const page = await database.events.list(owner.accountId, [ann], wanted);
    return (page?.messages ?? []).map(({ kind, payload }) => [kind, payload]);
  };
  /** A job of Ann that stays in upstream until it is told to stop, and then as long as a test wants. */
  const holdUpstream = () => {
    let begun: () => void = () => undefined;
    let end: () => void = () => undefined;
    const hasBegun = new Promise<void>((resolve) => (begun = resolve));
    const mayEnd = new Promise<void>((resolve) => (end = resolve));
    upstream.whileRunning = async () => {
      begun();
      await mayEnd;
      steps.push('the job has ended');
    };
    return { hasBegun, end };
  };
  return {
    clock,
    config,
    database,
    folders,
    holdUpstream,
    logger,
    mailCheck,
    reader,
    messages,
    parts,
    pastedAnswers,
    queue,
    recordSizes,
    setOwner,
    start,
    steps,
    timers,
    upstream,
  };
}

describe('[mail-connection] the mailbox of a person and the jobs', () => {
  const settings = {
    username: 'ann@example.org',
    sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
    reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
  };

  it('is tested by the worker, and asks for a new password once a job was refused with this one', async () => {
    const { database, folders, messages, start, timers, upstream } = await world();
    // Somebody whose folder cannot be used can connect a mailbox all the same.
    const open = vi.spyOn(folders, 'open').mockRejectedValue(new Error('no job may open it'));
    const { mailboxes } = (await start()).container;
    const find = async () => {
      const found = await mailboxes.find(owner, ann);
      return found.ok ? found.mailbox : undefined;
    };
    await mailboxes.save(owner, ann, { settings, password: 'marker' });
    expect(await find()).toMatchObject({ state: 'saved', test: { state: 'running' } });
    await timers.advance(POLL_MS);
    expect(await find()).toMatchObject({ state: 'saved', test: { state: 'passed' } });
    expect(open).not.toHaveBeenCalled();
    expect(upstream.calls).toEqual([]);

    // As a job leaves it that read the mail, for whoever tells people of it.
    await database.requests.addNews(ann, {
      jobId: asJobId('job-of-mail'),
      startedAt: new Date(8_640_000_000_000_000),
      happened: [{ kind: 'credentials_failed', payload: {} }],
    });
    await timers.advance(120_000);
    expect(await find()).toMatchObject({ state: 'reconnect' });
    expect(await messages()).toEqual([['credentials_failed', {}]]);
  });
});

describe('[profile] a start with a version that has a place of its own for where somebody lives', () => {
  it('uses it from the first request and the first job on, and the consent stays', async () => {
    const { database, queue, start, timers, upstream } = await world();
    const details = { name: 'Ann', email: 'ann@example.org', region: 'Oklahoma', country: 'USA' };
    const consent = {
      ...{ givenBy: owner.accountId, givenAt: new Date('2026-12-30T00:00:00Z') },
      ...({ givenFor: 'self', wording: 'Yes' } as const),
    };
    const profile = { ...details, place: 'us_other' };
    await database.people.changeProfile(ann, 1, { profile, consent });
    await database.people.changeSettings(ann, { startingSet: 'all' });
    const before = await database.people.find(ann);
    const handed = vi.spyOn(upstream, 'setProfile');
    await queue('update_profile');
    await start();
    expect(await database.people.find(ann)).toEqual({
      ...before,
      profile: { ...details, place: 'oklahoma' },
    });
    await timers.advance(0);
    expect(handed.mock.calls.map(([, given]) => given)).toMatchObject([{ place: 'oklahoma' }]);
  });
});

describe('[job-cycle] the server does the jobs in the queue', () => {
  it('makes the missing folders first, and then does what waits', async () => {
    const { queue, start, timers, upstream, folders } = await world();
    const stateOf = await queue('prepare');
    await start();
    await timers.advance(0);
    expect(await stateOf()).toBe('done');
    expect(upstream.calls.map(({ method }) => method)).toEqual(
      expect.arrayContaining(['setProfile', 'prepare']),
    );
    await expect(folders.open(ann)).resolves.toContain(ann);
  });

  it('[record-size-warning] says that a record gets very large right after the job that left it, and at the next start', async () => {
    const { logger, parts, queue, recordSizes, start, timers, upstream } = await world();
    const warnings = () =>
      logger.entries.filter(({ fields }) => fields['problemCode'] === 'RECORD-03');
    upstream.whileRunning = () => {
      recordSizes.set(ann, 20 * 1024 * 1024);
      return Promise.resolve();
    };
    const first = await start();
    await timers.advance(0);
    expect(warnings()).toEqual([]);
    const stateOf = await queue('prepare');
    await timers.advance(60_000);
    expect(await stateOf()).toBe('done');
    expect(warnings()).toMatchObject([{ level: 'warn', fields: { personId: ann } }]);
    expect(first.container.largeRecords.isLarge(ann)).toBe(true);
    await first.stop();

    const second = await start({ ...parts, timers: new FakeTimers() });
    await timers.advance(0);
    expect(second.container.largeRecords.isLarge(ann)).toBe(true);
    expect(warnings()).toHaveLength(2);
  });

  it('[dashboard] knows how many letters are written until the list has them, and not any longer', async () => {
    const { database, queue, start, timers } = await world();
    const stateOf = await queue('prepare');
    const { container } = await start();
    const written = () => container.lettersSoFar.of({ id: asJobId('job-1'), state: 'running' });
    const seen: unknown[] = [];
    const save = database.requests.save.bind(database.requests);
    vi.spyOn(database.requests, 'save').mockImplementation((...given) => {
      seen.push(written());
      return save(...given);
    });
    await timers.advance(0);
    expect(await stateOf()).toBe('done');
    // The companies of the fake: two with an address, and one with only a form.
    expect(seen.at(-1)).toBe(2);
    expect(written()).toBeUndefined();
  });

  it('does a job that a request has started, once', async () => {
    const { start, timers, upstream } = await world();
    const { container } = await start();
    expect(await container.jobStarts.add(owner, ann, 'prepare')).toMatchObject({ queued: true });
    await timers.advance(3 * POLL_MS);
    expect(upstream.calls.filter(({ method }) => method === 'prepare')).toHaveLength(1);
  });

  it('brings saved details into the folder, the newest ones last, also when a job runs already', async () => {
    const { database, holdUpstream, start, timers, upstream } = await world();
    const { container } = await start();
    const profile = {
      name: 'Ann',
      email: 'ann@example.org',
      country: 'United Kingdom',
      place: 'uk',
    };
    const save = async (basedOn: number, city: string) => {
      const input = { basedOn, profile: { ...profile, city } };
      const result = await container.people.changeProfile(owner, ann, input);
      if (!result.ok) throw new Error(`Refused: ${result.reason}`);
      await container.detailsHandOver.start(owner, result.person);
    };
    const { hasBegun, end } = holdUpstream();
    await save(1, 'Leeds');
    await timers.advance(POLL_MS);
    await hasBegun;
    await save(2, 'York');
    end();
    await timers.advance(2 * POLL_MS);
    const handedOver = upstream.calls.filter(({ method }) => method === 'setProfile');
    expect(handedOver).toHaveLength(2);
    // The version of the second change.
    expect(await database.folderDetails.versionIn(ann)).toBe(3);
  });

  // Nobody has approved anything here, so a job that sends finds nothing to send.
  it.each<Environment>([
    {},
    { JOB_ISOLATION: 'weaker' },
    { LOG_LEVEL: 'debug' },
    { LETTERS_A_DAY: '500' },
  ])(
    'sends no letter without an approval and reads no mail, whatever waits and is set: %j',
    async (settings) => {
      const { queue, start, timers, upstream } = await world(settings);
      const states = new Map<JobKind, () => Promise<string | undefined>>();
      for (const kind of JOB_KINDS) states.set(kind, await queue(kind));
      await start();
      await timers.advance(JOB_KINDS.length * POLL_MS);
      for (const [kind, stateOf] of states) {
        const isWriting = ['prepare', 'chase', 'update_profile'].includes(kind);
        expect([kind, await stateOf()]).toEqual([kind, isWriting ? 'done' : 'failed']);
      }
      const called = new Set(upstream.calls.map(({ method }) => method));
      // The forms that wait are listed at the end of a job, which sends nothing either.
      expect([...called].sort()).toEqual([
        ...['listForms', 'prepare', 'readRecord', 'setProfile', 'writeReminders'],
      ]);
      expect(upstream.delivered).toEqual([]);
    },
  );

  it('tells the owner once why a job failed, and what one did that is done', async () => {
    const { messages, queue, start, timers } = await world();
    await queue('act');
    await queue('prepare');
    await start();
    await timers.advance(60_000);
    const told = await messages();
    expect(told).toHaveLength(3);
    expect(told).toEqual(
      expect.arrayContaining([
        ['job_failed', { reason: 'not-started' }],
        ['letters_ready', { firstLetters: ['req-00000001', 'req-00000002'] }],
        ['action_needed', { forms: ['req-00000003'] }],
      ]),
    );
  });

  it('has the list up to date after a job, with the time, and tells after a crash what is left', async () => {
    const { database, messages, queue, start, timers } = await world();
    vi.spyOn(database.events, 'add').mockRejectedValue(new Error('No answer'));
    await queue('prepare');
    const first = await start();
    await timers.advance(POLL_MS);
    const { readAt, requests } = await database.requests.list(ann);
    expect(readAt).toBeInstanceOf(Date);
    expect(requests).toHaveLength(3);
    expect(await messages()).toEqual([]);
    await first.stop();
    expect(timers.count).toBe(0);

    vi.restoreAllMocks();
    // No job comes.
    await start();
    await timers.advance(0);
    expect(await messages()).toHaveLength(2);
    await timers.advance(60_000);
    expect(await messages()).toHaveLength(2);
  });

  it('says after a crash whom to ask, because the job that is started again fails too', async () => {
    const { database, queue, start, timers, upstream } = await world();
    const reasonOf = async (id: string) =>
      (await database.jobRepository.find(ann, asJobId(id)))?.failure;
    // What an app leaves behind that is gone in the middle of a job.
    await queue('prepare');
    const mark = 'of the app that is gone';
    const job = await database.jobRepository.claimNext({
      mark,
      startedAt: new Date(0),
      except: [],
    });
    if (job === undefined) throw new Error('Expected a job');
    expect(await database.jobRepository.beat({ id: job.id, mark })).toBe(true);
    const [none, own] = [{ kind: 'none' }, { kind: 'job', jobId: job.id }] as const;
    expect(await database.requests.replaceMark(ann, none, own)).toBe(true);
    const profile = { name: 'Ann', email: 'ann@example.org', place: 'uk' } as const;
    await upstream.setProfile(ann, profile, new AbortController().signal);
    upstream.calls.length = 0;

    await start();
    await timers.advance(3 * 60_000);
    expect(await reasonOf('job-1')).toBe('cut-off');
    await queue('prepare');
    await timers.advance(POLL_MS);
    expect(await reasonOf('job-2')).toBe('folder');
    expect(upstream.calls.filter(({ method }) => method !== 'readRecord')).toEqual([]);
    for (const reason of ['cut-off', 'folder'] as const) {
      expect(whyJobFailed(reason)).toContain('sk whoever runs Unlisted');
      expect(whyJobFailed(reason)).toContain('one may arrive twice');
    }
  });

  it('starts no job for somebody whose record was changed since the last one', async () => {
    const { queue, start, timers, upstream, logger } = await world();
    await queue('update_profile');
    await start();
    await timers.advance(0);
    const record = { ...(await upstream.readRecord(ann)), fingerprint: 'made-up' };
    vi.spyOn(upstream, 'readRecord').mockResolvedValue(record);
    const stateOf = await queue('prepare');
    await timers.advance(POLL_MS);
    expect(await stateOf()).toBe('failed');
    expect(upstream.calls.map(({ method }) => method)).not.toContain('prepare');
    expect(logger.entries.map(({ message }) => message)).toContainEqual(
      expect.stringMatching(/^No job starts for a person/),
    );
  });

  it('[isolation-rule-7] does them again once an admin said to use what is there', async () => {
    const { database, queue, start, timers, upstream } = await world();
    await queue('update_profile');
    const { address } = await start();
    await timers.advance(0);
    const record = { ...(await upstream.readRecord(ann)), fingerprint: 'made-up' };
    const read = vi.spyOn(upstream, 'readRecord').mockResolvedValue(record);
    await queue('prepare');
    await timers.advance(POLL_MS);
    const all = { onlyUnread: false, after: undefined, atMost: 10, forAdmins: true };
    expect(await database.events.list(admin.accountId, [], all)).toMatchObject({
      messages: [{ kind: 'work_on_hold', personId: ann }],
    });
    expect((await fetch(`${address}/api/admin/on-hold`)).status).toBe(401);
    const { onHold } = given;
    if (onHold === undefined) throw new Error('Expected the page of the admins');
    expect(await onHold.list(admin)).toMatchObject({
      people: [{ id: ann, why: 'other', since: expect.any(Date) as Date }],
    });
    expect(await onHold.useWhatIsThere(admin, ann, 'made-up')).toEqual({ ok: true });
    expect(await onHold.list(admin)).toEqual({ ok: true, people: [] });
    const stateOf = await queue('prepare');
    await timers.advance(POLL_MS);
    expect(await stateOf()).toBe('done');
    read.mockRestore();
  });

  it('[dashboard] says on the overview of the person that their work is on hold, and why', async () => {
    const { parts, queue, start, timers, upstream } = await world();
    const { address } = await start({ ...parts, actorSource: signedInByHeader([owner]) });
    const stuck = async (): Promise<unknown[]> => {
      const url = `${address}/api/people/${ann}/overview`;
      const answer = await fetch(url, { headers: as(owner) });
      const { stuck: why, hold } = (await answer.json()) as Overview;
      return [why, hold];
    };
    await queue('update_profile');
    await timers.advance(POLL_MS);
    expect(await stuck()).toEqual(['no-consent', undefined]);
    const record = { ...(await upstream.readRecord(ann)), fingerprint: 'made-up' };
    vi.spyOn(upstream, 'readRecord').mockResolvedValue(record);
    expect(await stuck()).toEqual(['on-hold', { why: 'other', adminsWereTold: false }]);
    // The first job that is refused tells the admins.
    await queue('prepare');
    await timers.advance(POLL_MS);
    const since = expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as string;
    expect(await stuck()).toEqual(['on-hold', { why: 'other', since, adminsWereTold: true }]);
  });
});

describe('[review-approve] a server with letters that somebody approved', () => {
  const PASSWORD = 'made-up-app-password';
  const settings = {
    username: 'ann@example.org',
    sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
    reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
  } as const;

  /** Ann agreed, connected a mailbox, and has two letters that wait. */
  async function withLetters(environment: Environment = {}) {
    const it = await world(environment);
    const { database, queue, start, timers } = it;
    await queue('prepare');
    const { container } = await start();
    await timers.advance(0);
    const [hash, ids] = [new NodeTextHash(), new RandomUuidGenerator()];
    const { clock } = it.parts;
    const store = new CredentialStore(database.credentialRepository, container.secretBox, ids);
    await container.mailboxes.save(owner, ann, { settings, password: PASSWORD });
    // Its test is a job.
    await timers.advance(POLL_MS);
    const [mailbox] = await store.listMailConnections(ann);
    if (mailbox === undefined) throw new Error('No mailbox');
    const { people, requests, sendings } = database;
    const consent = { givenBy: owner.accountId, givenFor: 'self', wording: 'Yes' } as const;
    await people.addConsent(ann, 1, { ...consent, givenAt: clock.now() });
    const service = new Sendings({
      ...{
        access: container.access,
        people,
        mailboxes: store,
        remindersWait: new RemindersWait({ looks: database.looks, mailboxes: store }),
        keptBackReminders: new KeptBackReminders({ repository: requests, logger: it.logger }),
        requests,
        sendings,
        hash,
        clock,
        ids,
      },
    });
    /** Presses "Send" for all that waits, but for so many letters. */
    const approve = async (setAside = 0): Promise<string> => {
      const [person, stored] = [await people.find(ann), await requests.load(ann)];
      if (person?.consent === undefined || stored === undefined) throw new Error('No Ann');
      const shown = stored.waiting.map((letter) => ({
        ref: letter.ref,
        fingerprint: fingerprintOf(letter, hash),
      }));
      const result = await service.approve(owner, ann, {
        ...{ listVersion: stored.lettersVersion, profileVersion: person.profileVersion },
        ...{ letters: shown.slice(setAside), setAside: shown.slice(0, setAside) },
        consent: consentFingerprint(person.consent, hash),
        mailbox: connectionFingerprint(mailbox, hash) ?? '',
        sendAllTheSame: false,
      });
      return result.ok ? 'approved' : result.reason;
    };
    const waiting = async () => (await database.requests.load(ann))?.waiting ?? [];
    return { ...it, approve, container, waiting };
  }

  it('sends them once, from the mailbox of the person, and shows what became of each', async () => {
    const { approve, database, logger, timers, upstream, waiting } = await withLetters();
    const sendQueued = vi.spyOn(upstream, 'sendQueued');
    const letters = await waiting();
    expect(letters).toHaveLength(2);
    expect(await approve()).toBe('approved');
    await timers.advance(3 * POLL_MS);
    expect(upstream.delivered.map(({ letter }) => letter)).toEqual(letters);
    expect(sendQueued).toHaveBeenCalledTimes(1);
    const login = sendQueued.mock.calls[0]?.[1];
    expect(login?.settings).toEqual(settings);
    expect(login?.password.reveal()).toBe(PASSWORD);
    expect(await waiting()).toEqual([]);
    const last = await database.sendings.findLast(ann);
    expect(last?.letters.map(({ state }) => state)).toEqual(['went', 'went']);
    for (const personal of [PASSWORD, 'example.org', 'Example Broker']) {
      expect(logger.contains(personal)).toBe(false);
    }
  });

  it('[mail-connection] asks for another password once the mail server refused this one', async () => {
    const { approve, container, messages, timers, upstream, waiting } = await withLetters();
    const stateOf = async () => {
      const found = await container.mailboxes.find(owner, ann);
      return found.ok ? found.mailbox.state : undefined;
    };
    expect(await stateOf()).toBe('saved');
    upstream.mailProblem = 'wrong-password';
    expect(await approve()).toBe('approved');
    await timers.advance(2 * POLL_MS);
    expect(upstream.delivered).toEqual([]);
    expect(await stateOf()).toBe('reconnect');
    expect(await messages()).toContainEqual(['credentials_failed', {}]);
    // The same password is not tried again, although the server would take it now.
    upstream.mailProblem = undefined;
    const calls = upstream.calls.filter(({ method }) => method === 'sendQueued').length;
    expect(await approve()).toBe('mailbox-not-ready');
    await timers.advance(2 * POLL_MS);
    expect(upstream.calls.filter(({ method }) => method === 'sendQueued')).toHaveLength(calls);

    await container.mailboxes.save(owner, ann, { settings, password: `${PASSWORD}-2` });
    expect(await approve()).toBe('mailbox-not-ready');
    await timers.advance(POLL_MS);
    expect(await approve()).toBe('approved');
    await timers.advance(2 * POLL_MS);
    expect(await waiting()).toEqual([]);
    expect(upstream.delivered).toHaveLength(2);
  });

  it('sends nothing for somebody whose account an admin has disabled since', async () => {
    const { approve, database, setOwner, timers, upstream, waiting } = await withLetters();
    const letters = await waiting();
    expect(await approve()).toBe('approved');
    setOwner('disabled');
    await timers.advance(3 * POLL_MS);
    expect(upstream.delivered).toEqual([]);
    const { jobId } = (await database.sendings.findLast(ann)) ?? {};
    if (jobId === undefined) throw new Error('Nothing was approved');
    const job = await database.jobRepository.find(ann, jobId);
    expect(job).toMatchObject({ state: 'failed', failure: 'not-allowed' });
    // It was used up, so nothing goes either once the account is enabled again.
    setOwner('active');
    await timers.advance(3 * POLL_MS);
    expect(upstream.delivered).toEqual([]);
    expect(await waiting()).toEqual(letters);
    // Only when somebody sends them as always.
    expect(await approve()).toBe('approved');
    await timers.advance(3 * POLL_MS);
    expect(upstream.delivered.map(({ letter }) => letter)).toEqual(letters);
  });

  it('counts the letters of a day by LETTERS_A_DAY, and tells the job which are left out', async () => {
    const { approve, timers, upstream, waiting } = await withLetters({ LETTERS_A_DAY: '1' });
    const [first, second] = await waiting();
    expect(await approve()).toBe('approved');
    await timers.advance(POLL_MS);
    expect(upstream.delivered.map(({ letter }) => letter)).toEqual([first]);
    expect(await waiting()).toEqual([second]);
    // With another approval, but not today.
    expect(await approve()).toBe('approved');
    await timers.advance(POLL_MS);
    expect(upstream.delivered).toHaveLength(1);
  });

  it('leaves out in the removal tool what the person left out, and marks what they sent', async () => {
    const { approve, container, timers, upstream, waiting } = await withLetters();
    const [first, second] = await waiting();
    expect(await approve(1)).toBe('approved');
    await timers.advance(POLL_MS);
    expect(upstream.delivered.map(({ letter }) => letter)).toEqual([second]);
    expect(await waiting()).toEqual([]);
    // It does not wait any more, so there is nothing to mark.
    if (first === undefined) throw new Error('No letter');
    const hash = new NodeTextHash();
    const shown = [{ ref: first.ref, fingerprint: fingerprintOf(first, hash) }];
    const started = await container.jobStarts.add(owner, ann, 'act', whatToAct('mark-sent', shown));
    expect(started).toMatchObject({ queued: true });
    await timers.advance(POLL_MS);
    expect(upstream.calls.map(({ method }) => method)).not.toContain('markSent');
  });

  it('[schedule] goes on each day: an answer is found, a reminder is written, and nothing goes out', async () => {
    const { approve, clock, database, messages, timers, upstream, waiting } = await withLetters();
    await database.people.noteSetUpFinished(ann);
    await approve();
    await timers.advance(2 * POLL_MS);
    const [first, second] = upstream.delivered.map(({ letter }) => letter.ref);
    if (first === undefined || second === undefined) throw new Error('Two letters have to be gone');
    /** So many days on, in the evening, and long enough for a round. */
    const after = async (days: number): Promise<void> => {
      clock.advanceMs(days * 24 * 60 * 60_000);
      await timers.advance(60_000);
    };
    const kinds = async () =>
      (await database.jobRepository.listNewest(ann, 50))
        .filter(({ origin }) => origin === 'schedule')
        .map(({ kind }) => kind)
        .reverse();
    clock.advanceMs(20 * 60 * 60_000);
    await after(0);
    expect(await kinds()).toEqual([]);

    // One company asks for more the day after, and the other one says nothing for a month.
    upstream.receive(ann, { ref: first, kind: 'wants_id' });
    await after(1);
    expect(await kinds()).toEqual(['read_replies', 'chase']);
    const states = async () =>
      new Map((await upstream.readRecord(ann)).requests.map(({ ref, state }) => [ref, state]));
    expect((await states()).get(first)).not.toBe('sent');
    const sent = upstream.delivered.length;
    await after(40);
    expect((await kinds()).slice(2)).toEqual(['read_replies', 'prepare']);
    expect(await waiting()).toContainEqual(
      expect.objectContaining({ ref: second, followUp: 'reminder' }),
    );
    for (let day = 0; day < 3; day += 1) await after(1);
    expect((await waiting()).filter(({ ref }) => ref === second)).toHaveLength(1);

    // All of that waits for a yes, and people heard of the reminder once.
    expect(upstream.delivered).toHaveLength(sent);
    const told = (await messages()).map((each) => (each as readonly unknown[])[0]);
    expect(told.filter((kind) => kind === 'request_overdue')).toHaveLength(1);
    expect(told).not.toContain('job_failed');
  });
});

describe('[reply-classes] an answer that somebody pasted, and the forms', () => {
  it('go through the jobs of the server: the letter is marked, the answer is noted once, and no text stays', async () => {
    const it = await world();
    const { database, logger, pastedAnswers, queue, start, timers, upstream } = it;
    await queue('prepare');
    const { container } = await start();
    await timers.advance(0);
    const stored = await database.requests.load(ann);
    const [letter] = stored?.waiting ?? [];
    const form = stored?.requests.find(({ via }) => via === 'form');
    if (letter === undefined || form === undefined) throw new Error('No letter or form');
    // The job that wrote them has listed the forms too.
    expect(await database.waitingForms.find(ann, form.ref)).toMatchObject({
      form: { ref: form.ref, brokerName: form.brokerName },
    });

    const text = 'We need your ID. marker';
    const sentMyself = fingerprintOf(letter, new NodeTextHash());
    const add = () =>
      container.answersByHand.add(owner, ann, { ref: letter.ref, text, sentMyself });
    const started = await add();
    if (!started.ok) throw new Error(started.reason);
    await timers.advance(POLL_MS);
    expect(await database.jobRepository.find(ann, asJobId(started.run.id))).toMatchObject({
      state: 'done',
    });
    const { replies } = await database.replies.list(ann);
    expect(replies).toMatchObject([{ ref: letter.ref, origin: 'pasted', content: 'kept' }]);
    expect(upstream.calls.filter(({ method }) => method === 'addReply')).toHaveLength(1);
    expect(upstream.delivered).toEqual([]);
    expect(pastedAnswers.texts).toEqual([]);
    expect(logger.contains('marker')).toBe(false);
    expect(await add()).toMatchObject({ ok: false, reason: 'same-answer' });
  });

  it('leave no text of a job that is never done', async () => {
    const { database, pastedAnswers, queue, start, timers, upstream } = await world();
    await queue('prepare');
    const { container } = await start();
    await timers.advance(0);
    const [letter] = (await database.requests.load(ann))?.waiting ?? [];
    if (letter === undefined) throw new Error('No letter');
    const sentMyself = fingerprintOf(letter, new NodeTextHash());
    await container.answersByHand.add(owner, ann, { ref: letter.ref, text: 'marker', sentMyself });
    expect(pastedAnswers.texts).toEqual(['marker']);
    // Their record was changed by somebody else, so no job starts for them.
    const record = { ...(await upstream.readRecord(ann)), fingerprint: 'made-up' };
    vi.spyOn(upstream, 'readRecord').mockResolvedValue(record);
    await timers.advance(POLL_MS);
    expect((await database.jobRepository.listNewest(ann, 1))[0]?.state).toBe('failed');
    expect(upstream.calls.map(({ method }) => method)).not.toContain('addReply');
    expect(pastedAnswers.texts).toEqual([]);
  });
});

describe('[review-approve] while nobody knows whether a letter went', () => {
  const letter: LetterInDoubt = {
    ...{ ref: asRequestRef('req-00000001'), kind: 'first-letter', brokerName: 'Synthetic Broker' },
    ...{ sendId: asSendId('send-1'), jobId: asJobId('job-0'), fingerprint: 'f', state: 'open' },
    ...{ isWithFirst: false, letter: undefined },
  };

  it('writes nothing for the person, and goes on once they have said something', async () => {
    const { database, queue, start, timers, upstream } = await world();
    const inDoubt = vi.spyOn(database.sendings, 'listInDoubt').mockResolvedValue([letter]);
    const prepare = vi.spyOn(upstream, 'prepare');
    const states = [await queue('prepare'), await queue('update_profile')];
    await start();
    await timers.advance(2 * POLL_MS);
    expect(await Promise.all(states.map((stateOf) => stateOf()))).toEqual(['failed', 'failed']);
    const called = new Set(upstream.calls.map(({ method }) => method));
    expect([...called]).toEqual(['readRecord']);

    inDoubt.mockResolvedValue([]);
    const stateOf = await queue('prepare');
    await timers.advance(POLL_MS);
    expect(await stateOf()).toBe('done');
    // "I cannot tell".
    inDoubt.mockResolvedValue([{ ...letter, state: 'cannot-tell' }]);
    const next = await queue('prepare');
    await timers.advance(POLL_MS);
    expect(await next()).toBe('done');
    expect(prepare.mock.calls.map(([, { mayHaveGone }]) => mayHaveGone)).toEqual([
      [],
      [letter.ref],
    ]);
  });

  it('still tells what the job before did, when that could not be saved right after it', async () => {
    const { database, messages, queue, start, timers, upstream } = await world();
    await queue('update_profile');
    await start();
    await timers.advance(0);
    const save = vi.spyOn(database.requests, 'save');
    upstream.whileRunning = () => {
      upstream.whileRunning = undefined;
      save.mockRejectedValueOnce(new Error('No answer'));
      return Promise.resolve();
    };
    const wrote = await queue('prepare');
    await timers.advance(POLL_MS);
    expect(await wrote()).toBe('done');
    expect(await messages()).toEqual([]);

    vi.spyOn(database.sendings, 'listInDoubt').mockResolvedValue([letter]);
    const stateOf = await queue('prepare');
    await timers.advance(POLL_MS);
    expect(await stateOf()).toBe('failed');
    await timers.advance(60_000);
    expect((await messages()).map((message) => (message as unknown[])[0]).sort()).toEqual([
      'action_needed',
      'job_failed',
      'letters_ready',
    ]);
  });
});

describe('[job-cycle] a start without jobs', () => {
  it('answers requests when the folders of the people are gone, and says so', async () => {
    const { folders, queue, start, timers, upstream, logger } = await world();
    const stateOf = await queue('prepare');
    vi.spyOn(folders, 'setUp').mockRejectedValue(
      new PersonFolderError('no-data', 'The folders are not there', 'everybody'),
    );
    const { address } = await start();
    await timers.advance(5 * POLL_MS);
    expect((await fetch(`${address}/healthz`)).status).toBe(200);
    expect(await stateOf()).toBe('queued');
    expect(upstream.calls).toEqual([]);
    expect(logger.entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        fields: expect.objectContaining({ problemCode: 'DISK-02' }) as unknown,
      }),
    );
  });

  it('[start-check] says so until the next start, also once the folders are there', async () => {
    const { folders, start } = await world();
    const right = await checkAfter(start);
    expect(right.map(({ state }) => state)).toEqual(Array(5).fill('right'));
    vi.spyOn(folders, 'setUp').mockRejectedValueOnce(
      new PersonFolderError('no-data', 'The folders are not there', 'everybody'),
    );
    const later = await checkAfter(start);
    expect(later[1]).toMatchObject({ what: 'data', state: 'wrong', problem: { code: 'DISK-02' } });
  });

  it.each(['listen', 'the folders'])('starts no job when the start fails: %s', async (what) => {
    const { config, database, parts, queue, steps, timers, upstream } = await world();
    const stateOf = await queue('prepare');
    if (what === 'the folders') {
      vi.spyOn(database.people, 'listWithoutFolder').mockRejectedValue(new Error('No answer'));
    }
    const listenAddress = what === 'listen' ? '192.0.2.1' : config.listenAddress;
    await expect(startServer({ ...config, listenAddress }, parts)).rejects.toThrow();
    await timers.advance(5 * POLL_MS);
    expect(await stateOf()).toBe('queued');
    expect(upstream.calls).toEqual([]);
    expect(steps).toEqual(['the database is closed']);
    expect(timers.count).toBe(0);
  });
});

describe('[job-cycle] a start with everything else that it does', () => {
  // Whatever fails after the first job has begun would close the database under it.
  it('starts the jobs last, after the code for the first admin and the clean-up of the sessions', async () => {
    const { config, database, parts, steps } = await world();
    vi.spyOn(database.sessionRepository, 'removeOlder').mockImplementation(() => {
      steps.push('the clean-up has begun');
      return Promise.resolve(0);
    });
    vi.spyOn(Worker.prototype, 'start').mockImplementation(() => {
      steps.push('the jobs have begun');
    });
    const showSetupCode = () => {
      steps.push('the code is shown');
    };
    const server = await startServer(config, { ...parts, showSetupCode });
    undo.push(server.stop);
    expect(steps).toEqual(['the code is shown', 'the clean-up has begun', 'the jobs have begun']);
  });
});

describe('[retention] what goes by itself while the app runs', () => {
  const DAY = 24 * 60 * 60_000;

  const noted = ({
    auditRepository,
    linkRepository,
    replies,
    sessionRepository,
  }: OpenRepositories) => ({
    sessions: vi.spyOn(sessionRepository, 'removeOlder'),
    links: vi.spyOn(linkRepository, 'removeOver'),
    replies: vi.spyOn(replies, 'removeOld'),
    audit: vi.spyOn(auditRepository, 'removeOlderThan'),
  });

  it('is looked for at the start and once a day, until the app stops', async () => {
    const { database, start, timers } = await world({ AUDIT_KEPT_FOR_DAYS: '400' });
    const calls = noted(database);
    const server = await start();
    for (const call of Object.values(calls)) expect(call).toHaveBeenCalledTimes(1);
    await timers.advance(2 * DAY);
    for (const call of Object.values(calls)) expect(call).toHaveBeenCalledTimes(3);
    expect(calls.audit.mock.calls).toEqual([[400], [400], [400]]);
    await server.stop();
    await timers.advance(2 * DAY);
    for (const call of Object.values(calls)) expect(call).toHaveBeenCalledTimes(3);
  });

  it('[links] is each link that needs a password, while nobody signs in with one', async () => {
    const { config, database, parts } = await world();
    const calls = noted(database);
    const startWith = async (waysToSignIn: AppConfig['waysToSignIn']): Promise<void> => {
      const server = await startServer({ ...config, waysToSignIn }, parts);
      undo.push(server.stop);
    };
    await startWith({ password: true, service: undefined });
    await startWith({ password: false, service: 'https://sign-in.example.org/' });
    expect(calls.links.mock.calls.map(([{ purposes }]) => purposes)).toEqual([
      [],
      LINK_PURPOSES.filter((purpose) => purpose !== 'other-service'),
    ]);
  });

  it('is never an audit entry without a limit', async () => {
    const { database, start, timers } = await world({ AUDIT_KEPT_FOR_DAYS: '' });
    const calls = noted(database);
    await start();
    await timers.advance(2 * DAY);
    expect(calls.audit).not.toHaveBeenCalled();
    expect(calls.replies).toHaveBeenCalledTimes(3);
  });

  it('[failure-contract] stops neither the app nor the rest when it fails, and the log has no stored value', async () => {
    const { database, logger, queue, start, timers } = await world({ AUDIT_KEPT_FOR_DAYS: '7' });
    const calls = noted(database);
    for (const call of Object.values(calls)) call.mockRejectedValue(new Error('marker'));
    const server = await start();
    const stateOf = await queue('prepare');
    await timers.advance(2 * DAY);
    expect(await stateOf()).toBe('done');
    for (const call of Object.values(calls)) expect(call).toHaveBeenCalledTimes(3);
    const errors = logger.entries.filter(({ level }) => level === 'error');
    // The texts are looked for after each reading too, so the log says it once until it works again.
    expect(errors.map(({ message }) => message.split(' could not')[0]).sort()).toEqual([
      ...Array<string>(3).fill('Links that are over'),
      ...Array<string>(3).fill('Old entries of the audit trail'),
      ...Array<string>(3).fill('Sessions that are over'),
      'The text of old replies',
    ]);
    for (const { fields } of errors) expect(fields).toMatchObject({ problemCode: 'APP-01' });
    expect(logger.contains('marker')).toBe(false);
    await expect(server.stop()).resolves.toBeUndefined();
  });
});

describe('[job-cycle] a stop with a job that runs', () => {
  /** Says when what writes last is done, which takes longer than the job. The clean-ups never end. */
  function noteLastWriters({ database, steps }: Awaited<ReturnType<typeof world>>): void {
    const never = (): Promise<number> => new Promise(() => undefined);
    vi.spyOn(database.sessionRepository, 'removeOlder').mockImplementation(never);
    const add = database.auditRepository.add.bind(database.auditRepository);
    vi.spyOn(database.auditRepository, 'add').mockImplementation(async (entry) => {
      await add(entry);
      await new Promise((resolve) => setTimeout(resolve, 20));
      steps.push('the failed sign-ins are written down');
    });
  }

  it.each(['', 'also when the rest of the server does not close'])(
    'writes down the failed sign-ins after the job and before the database closes %s',
    async (what) => {
      const here = await world();
      noteLastWriters(here);
      if (what !== '') onClose.mockRejectedValue(new Error('made-up'));
      const { holdUpstream, queue, start, steps } = here;
      await queue('update_profile');
      const held = holdUpstream();
      const server = await start();
      await held.hasBegun;
      const refused = await fetch(server.address + SESSION_ADDRESS, {
        method: 'POST',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ann@example.org', password: 'made-up password' }),
      });
      expect(refused.status).toBe(401);
      const stopped = server.stop().catch(() => undefined);
      // Long enough for the requests, which are over by now.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(steps).toEqual([]);
      held.end();
      await stopped;
      expect(steps).toEqual([
        'the job has ended',
        'the failed sign-ins are written down',
        'the database is closed',
      ]);
    },
  );

  it('tells it to stop at once, and closes the database only when it has ended', async () => {
    const { holdUpstream, queue, start, steps, timers, upstream } = await world();
    const setProfile = vi.spyOn(upstream, 'setProfile');
    const [stateOf, waits] = [await queue('update_profile'), await queue('prepare')];
    const held = holdUpstream();
    const server = await start();
    await held.hasBegun;
    // A request that has not finished either. The job does not wait for its end.
    const socket = connect(Number(new URL(server.address).port), '127.0.0.1');
    socket.on('error', () => undefined);
    undo.push(() => Promise.resolve(socket.destroy()));
    await once(socket, 'connect');
    socket.write('POST /healthz HTTP/1.1\r\n');
    await fetch(`${server.address}/healthz`);

    const stopped = server.stop();
    expect(setProfile.mock.calls[0]?.[2].aborted).toBe(true);
    await timers.advance(0);
    // Its connections are cut after 0.1 seconds.
    await once(socket, 'close');
    expect(steps).toEqual([]);
    held.end();
    await stopped;
    expect(steps).toEqual(['the job has ended', 'the database is closed']);
    expect([await stateOf(), await waits()]).toEqual(['failed', 'queued']);
  });

  it('waits for the job also when the rest of the server does not close', async () => {
    const { holdUpstream, queue, start, steps } = await world();
    await queue('update_profile');
    const held = holdUpstream();
    onClose.mockRejectedValue(new Error('made-up'));
    const server = await start();
    await held.hasBegun;
    const stopped = server.stop().catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(steps).toEqual([]);
    held.end();
    expect(await stopped).toMatchObject({ problemCode: 'APP-02' });
    expect(steps).toEqual(['the job has ended', 'the database is closed']);
  });

  it('goes on after 6.5 seconds without the job', async () => {
    const { holdUpstream, queue, start, steps, timers, logger } = await world();
    await queue('update_profile');
    const held = holdUpstream();
    const server = await start();
    await held.hasBegun;
    const stopped = server.stop();
    await timers.advance(6_499);
    expect(steps).toEqual([]);
    await timers.advance(1);
    await stopped;
    expect(steps).toEqual(['the database is closed']);
    expect(logger.entries.map(({ message }) => message)).toContainEqual(
      expect.stringMatching(/^A job has not ended in time/),
    );
    held.end();
  });
});

describe('[notify-ntfy] a message outside the app', () => {
  const topic = 'made-up-topic';
  const token = 'marker-of-a-token';

  /** Ann's owner has a channel to a fake server, and a job of theirs is about to fail. */
  async function withChannel() {
    const ntfy = await FakeNtfyServer.start();
    undo.push(() => ntfy.stop());
    const its = await world({ OUTBOUND_ALLOW: ntfy.address });
    const names = new FakeNameLookup().set('localhost', ['127.0.0.1']);
    const start = () => its.start({ ...its.parts, names });
    const server = await start();
    const { channelAnswers } = server.container;
    const typed = { server: ntfy.address, topic, token };
    const added = await channelAnswers.add(owner.accountId, 'ntfy', typed);
    if (!added.ok) throw new Error(`Refused: ${added.reason}`);
    const failureOf = async () => {
      const [channel] = (await its.database.channels.list(owner.accountId)).channels;
      return channel?.failure;
    };
    /** A job fails, and the server has been asked to pass on that it did. */
    const failJob = async (): Promise<void> => {
      const isAsked = ntfy.isAsked();
      await its.queue('act');
      for (let tries = 0; tries < 30 && (await its.messages()).length === 0; tries += 1) {
        await its.timers.advance(POLL_MS);
      }
      await isAsked;
    };
    return { ...its, failJob, failureOf, ntfy, server };
  }

  it('goes from a job through the channel that is stored, with the kind and a link alone', async () => {
    const { database, failJob, failureOf, logger, ntfy } = await withChannel();
    await failJob();
    await vi.waitFor(() => {
      expect(ntfy.messages).toHaveLength(1);
    });
    const page = await database.events.list(owner.accountId, [ann], {
      ...{ onlyUnread: false, after: undefined, atMost: 10 },
    });
    expect(page?.messages.map(({ kind }) => kind)).toEqual(['job_failed']);
    expect(ntfy.messages).toEqual([
      {
        topic,
        title: 'Unlisted',
        message: 'Unlisted could not finish its work.',
        priority: 4,
        click: `http://localhost:3000/messages/${String(page?.messages[0]?.id)}`,
      },
    ]);
    expect(ntfy.requests[0]?.headers.authorization).toBe(`Bearer ${token}`);
    expect(await failureOf()).toBeUndefined();
    const stored = await database.channels.list(owner.accountId);
    const written = JSON.stringify([stored, logger.entries]);
    for (const secret of [topic, token]) expect(written).not.toContain(secret);
  });

  it('[notify-inbox] reaches the message centre and the channel, and both are the same one', async () => {
    const { failJob, ntfy, server } = await withChannel();
    await failJob();
    await vi.waitFor(() => {
      expect(ntfy.messages).toHaveLength(1);
    });
    const { messageAnswers } = server.container;
    const inbox = await messageAnswers.list(owner, {});
    expect(inbox).toMatchObject({
      messages: [{ kind: 'job_failed', personId: ann, personName: 'Ann', isRead: false }],
      unread: 1,
    });
    const id = String(inbox?.messages[0]?.id);
    expect(ntfy.messages[0]?.['click']).toBe(`http://localhost:3000/messages/${id}`);
    expect(await messageAnswers.list(admin, {})).toMatchObject({ messages: [], unread: 0 });
  });

  it('[notify-settings] can be tried out on the running server', async () => {
    const server = await (await world()).start();
    const ask = (path: string) =>
      fetch(server.address + path, {
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
      });
    // It is there, and not for somebody who is not signed in.
    expect((await ask('/api/channels/made-up/test')).status).toBe(401);
    expect((await ask('/api/channels/made-up/no-such-thing')).status).toBe(404);
  });

  it('leaves a note on a channel that refuses it, and a code in the log, and disturbs no job', async () => {
    const { failJob, failureOf, logger, ntfy, timers } = await withChannel();
    const whenIdle = timers.count;
    ntfy.refuses(403);
    await failJob();
    for (const wait of [5_000, 15_000]) {
      // A try has two limits for its time, and the wait for the next one is one timer.
      await vi.waitFor(() => {
        expect(timers.count).toBe(whenIdle + 1);
      });
      const isAsked = ntfy.isAsked();
      await timers.advance(wait);
      await isAsked;
    }
    await vi.waitFor(async () => {
      expect(await failureOf()).toMatchObject({ problem: 'sign-in-refused' });
    });
    expect(ntfy.requests).toHaveLength(3);
    const entry = logger.entries.find(({ fields }) => fields['problemCode'] === 'MESSAGES-01');
    expect(entry).toMatchObject({
      level: 'warn',
      fields: { channel: 'ntfy', problem: 'sign-in-refused', code: 'HTTP_403' },
    });
    const written = JSON.stringify([logger.entries, await failureOf()]);
    for (const secret of [topic, token, ntfy.address]) expect(written).not.toContain(secret);
  });

  it('[job-cycle] is given up when the app stops, before the database closes', async () => {
    const { failJob, failureOf, logger, ntfy, server, steps } = await withChannel();
    ntfy.hangs();
    await failJob();
    logger.warn = (
      (write) =>
      (...given) => {
        if (given[1]?.['messages'] === 1) steps.push('the message is given up');
        write.apply(logger, given);
      }
    )(logger.warn.bind(logger));
    await server.stop();
    expect(steps).toEqual(['the message is given up', 'the database is closed']);
    // It says nothing about the channel, which may well work.
    expect(await failureOf()).toBeUndefined();
  });

  it('[outbound-urls] says at each start that it may go without encryption, and only then', async () => {
    const codes = ({ logger }: { readonly logger: RecordingLogger }) =>
      logger.entries.map(({ fields }) => fields['problemCode']);
    expect(codes(await withChannel())).toContain('MESSAGES-03');
    const encrypted = await world({ OUTBOUND_ALLOW: 'https://ntfy.home.example' });
    await encrypted.start();
    expect(codes(encrypted)).not.toContain('MESSAGES-03');
  });
});
