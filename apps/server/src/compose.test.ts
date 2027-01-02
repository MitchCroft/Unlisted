import {
  asAccountId,
  asAuditEntryId,
  asJobId,
  asPersonId,
  asRequestRef,
  asSendId,
  letterName,
  UpstreamError,
  type Actor,
  type LetterInDoubt,
  type UpstreamRecord,
  type UpstreamRequest,
} from '@unlisted/core';
import {
  FakeClock,
  FakeMailCheck,
  FakeNameLookup,
  FakePersonFolders,
  FakeReplyTextReader,
  FakeTimers,
  FakeUpstreamGateway,
  RecordingLogger,
} from '@unlisted/testing';
import { describe, expect, it, vi } from 'vitest';
import { compose, composeWorker, openRepositories, type Adapters } from './compose.js';
import { loadConfig } from './config.js';
import { fakeRepositories } from './fake-repositories.test-helper.js';
import { GoneByFolder } from './letters/gone-by-folder.js';
import { fakeAdapters } from './test-support.js';

const SETTINGS = {
  BASE_URL: 'https://unlisted.example.org',
  DATA_ROOT: '/data',
  SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
};
const config = loadConfig(SETTINGS);

const adapters = {
  ...fakeAdapters(),
  names: new FakeNameLookup().set('mail.home', ['192.168.1.10']),
} satisfies Adapters;

const atHome = { host: 'mail.home', port: 587, use: 'sending' } as const;
const admin: Actor = {
  accountId: asAccountId('aaaaaaaa-0000-4000-8000-000000000001'),
  role: 'admin',
};

describe('[outbound-urls] the mail servers that the app may use', () => {
  it('has none on a private network as long as no admin has allowed one', async () => {
    const { mailServers } = compose(config, adapters);
    expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
  });

  it('asks the list in the database each time, and only an admin changes that', async () => {
    const { clock, timers } = { clock: new FakeClock(new Date(0)), timers: new FakeTimers() };
    const logger = new RecordingLogger();
    const options = { url: 'sqlite::memory:', appVersion: '0.0.0-test', clock, timers, logger };
    const repositories = await openRepositories(options);
    try {
      const { mailServers, mailServersForAdmins } = compose(config, {
        ...adapters,
        ...repositories,
      });
      expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
      await mailServersForAdmins.allow({ ...admin, role: 'user' }, atHome);
      expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
      expect(await mailServersForAdmins.allow(admin, atHome)).toEqual({ ok: true });
      expect(await mailServers.check([atHome])).toMatchObject({ usable: true });
      expect(await mailServers.check([{ ...atHome, port: 465 }])).toMatchObject({ usable: false });
      expect(await mailServersForAdmins.takeBack(admin, 1, 0)).toEqual({ ok: true });
      expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
    } finally {
      await repositories.close();
    }
  });

  it('cannot be opened with an environment variable', () => {
    // Whoever adds one that has to do with this has to look at #460 first.
    const names: string[] = [];
    const environment = new Proxy<Record<string, string | undefined>>(SETTINGS, {
      get: (target, name) => {
        names.push(String(name));
        return Reflect.get(target, name) as string | undefined;
      },
    });
    loadConfig(environment);
    expect(names).toContain('BASE_URL');
    expect(names.filter((name) => /MAIL|SMTP|IMAP|ALLOW|PRIVATE/.test(name)).sort()).toEqual([
      'ALLOW_HTTP_SIGN_IN',
      'MAIL_CERTIFICATES',
      // For messages through ntfy only, see the next test.
      'OUTBOUND_ALLOW',
    ]);
  });

  it('are not opened by the setting that allows servers for messages', async () => {
    const allowed = ['https://mail.home', 'http://mail.home:587', 'https://mail.home:587'];
    const settings = { ...SETTINGS, OUTBOUND_ALLOW: allowed.join() };
    const { mailServers } = compose(loadConfig(settings), adapters);
    expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
  });
});

const ADDED = { action: 'login', details: {} } as const;

describe('[admin-role] an admin who switches an account off', () => {
  it('ends the jobs that wait for it, and the log of the app says so', async () => {
    const { clock, timers } = { clock: new FakeClock(new Date(0)), timers: new FakeTimers() };
    const logger = new RecordingLogger();
    const options = { url: 'sqlite::memory:', appVersion: '0.0.0-test', clock, timers, logger };
    const repositories = await openRepositories(options);
    try {
      const { accountRepository, jobRepository, people } = repositories;
      const user = asAccountId('aaaaaaaa-0000-4000-8000-000000000002');
      for (const [id, role] of [
        [admin.accountId, 'admin'],
        [user, 'user'],
      ] as const) {
        const loginName = `${role}@example.org`;
        await accountRepository.addLocal(
          {
            ...{ id, role, displayName: role, email: loginName, addressKnownBy: 'admin' },
            ...{ loginName, passwordHash: 'made-up' },
          },
          { ...{ id: asAuditEntryId(id), personId: undefined, accountId: undefined }, ...ADDED },
        );
      }
      const zoe = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');
      await people.add({
        ...{ id: zoe, owner: user, consent: undefined },
        ...{ displayName: 'Zoe', startingSet: 'people-search', workContacts: false },
        reviewMode: 'every_batch',
        profile: { name: 'Zoe Example', email: 'zoe@example.org', place: 'uk' },
      });
      const id = asJobId('job-1');
      await jobRepository.add({
        ...{ id, personId: zoe, kind: 'prepare', arguments: {} },
        ...{ requestedBy: user, createdAt: clock.now() },
      });
      const { accounts } = compose(config, { ...adapters, ...repositories });
      expect(await accounts.disable(admin, user)).toEqual({ ok: true });
      expect(await jobRepository.find(zoe, id)).toMatchObject({ failure: 'not-allowed' });
      expect(logger.entries).toContainEqual({
        ...{ level: 'warn', fields: { jobs: 1 } },
        message: 'Jobs did not start: the account that asked for them was switched off',
      });
    } finally {
      await repositories.close();
    }
  });
});

describe('[audit-trail] how far back the audit trail goes', () => {
  it.each([
    ['', undefined],
    ['400', 400],
  ])('is said on the pages as AUDIT_KEPT_FOR_DAYS=%s says it', async (value, keptForDays) => {
    const limited = loadConfig({ ...SETTINGS, AUDIT_KEPT_FOR_DAYS: value });
    const { auditAnswers } = compose(limited, adapters);
    expect(await auditAnswers.ofAccount(admin, undefined)).toMatchObject({
      ok: true,
      answer: { lines: [], keptForDays },
    });
    expect((await auditAnswers.refusedSignIns(admin))?.keptForDays).toBe(keptForDays);
  });
});

describe('[review-approve] which letters have gone so far', () => {
  const zoe = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');
  const letterOf = (digit: string): LetterInDoubt => ({
    ...{ sendId: asSendId('send-1'), jobId: asJobId('job-1'), fingerprint: digit },
    ...{ ref: asRequestRef(`req-0000000${digit}`), brokerName: `Company ${digit}` },
    ...{ kind: 'first-letter', state: 'open', isWithFirst: false },
    letter: {
      ...{ to: `privacy@company-${digit}.example.org`, subject: 'Request' },
      text: `Letter ${digit}`,
    },
  });
  const letters = ['1', '2', '3'].map(letterOf);
  const requestOf = ({ letter, ref }: LetterInDoubt, more: Partial<UpstreamRequest>) =>
    ({
      ...{ ref, state: 'sent', answer: 'not_sent', reminder: 'not_written', log: [] },
      sentLetter: { subject: letter?.subject, text: letter?.text },
      ...more,
    }) as unknown as UpstreamRequest;
  const [went, cameBack, waits] = letters;
  if (!went || !cameBack || !waits) throw new Error('No letters');
  const record = {
    requests: [
      requestOf(went, {}),
      requestOf(cameBack, { state: 'bounced', bouncedTo: cameBack.letter?.to ?? '' }),
      requestOf(waits, { state: 'draft' }),
    ],
    waiting: [waits],
  } as unknown as UpstreamRecord;
  const partsOfJobs = () => {
    const repositories = fakeRepositories();
    const container = compose(config, { ...adapters, ...repositories });
    const gateway = new FakeUpstreamGateway();
    const readRecord = vi.spyOn(gateway, 'readRecord').mockResolvedValue(record);
    const logger = new RecordingLogger();
    const fromJobs = composeWorker({
      ...{ repositories, daily: config.daily, createGateway: () => gateway },
      ...{ access: container.access, lettersSoFar: container.lettersSoFar },
      largeRecords: container.largeRecords,
      ...{ mailServers: container.mailServers, secretBox: container.secretBox },
      ...{ unclearMail: container.unclearMail, ids: adapters.ids },
      ...{ notifyChannels: container.notifyChannels, baseUrl: config.baseUrl },
      ...{ clock: new FakeClock(), timers: new FakeTimers(), logger },
      folders: new FakePersonFolders(repositories.knownPeople),
      createReplyReader: () => new FakeReplyTextReader(),
      createMailboxTester: () => ({
        mailCheck: new FakeMailCheck(),
        reader: new FakeReplyTextReader(),
      }),
    });
    return { repositories, readRecord, logger, fromJobs };
  };

  it('are those that the removal tool has noted as gone, and not one that came back', async () => {
    const { fromJobs } = partsOfJobs();
    expect((await fromJobs.wentSoFar(zoe, letters)).map(({ ref }) => ref)).toEqual([went.ref]);
  });

  it('are known while the work is on hold, and not known while the folder cannot be read', async () => {
    const { repositories, readRecord, logger, fromJobs } = partsOfJobs();
    const gone = new GoneByFolder({ openJobs: repositories.openJobs, logger });
    const look = () => gone.of(zoe, letters, fromJobs);
    const [names, cut] = [
      new Set([letterName(went)]),
      { kind: 'job', jobId: asJobId('job-1') } as const,
    ];
    const unreadable = () =>
      readRecord.mockRejectedValue(new UpstreamError('unreadable-record', 'made up'));
    // The last job was cut off, as the app remembers it.
    await repositories.requests.replaceMark(zoe, { kind: 'none' }, cut);
    expect((await fromJobs.holdOf(zoe))?.why).toBe('cut-off');
    expect(await look()).toEqual(names);
    unreadable();
    expect((await fromJobs.holdOf(zoe))?.why).toBe('lost');
    expect(await look()).toBe('unreadable');
    readRecord.mockResolvedValue(record);

    // A job waits, so nobody can say that the work is on hold. The letters went all the same.
    await repositories.jobRepository.add({
      ...{ id: asJobId('job-2'), personId: zoe, kind: 'act', arguments: {} },
      ...{ requestedBy: admin.accountId, createdAt: new Date(0) },
    });
    expect(await fromJobs.holdOf(zoe)).toBeUndefined();
    expect(await look()).toEqual(names);
    unreadable();
    expect(await look()).toBe('unreadable');
  });

  it('are asked for only while the work can be on hold, because then the next job stores it', async () => {
    const { repositories, readRecord, logger } = partsOfJobs();
    const gone = new GoneByFolder({ openJobs: repositories.openJobs, logger });
    const wentSoFar = vi.fn(() => Promise.resolve([went]));
    const holdOf = () => Promise.resolve(undefined);
    expect(await gone.of(zoe, letters, { holdOf, wentSoFar })).toEqual(new Set());
    const told = letters.map((letter) => ({ ...letter, state: 'to-mark' as const }));
    const lost = { why: 'lost', since: undefined, adminsWereTold: true } as const;
    // Somebody has said already that these went.
    const held = { holdOf: () => Promise.resolve(lost), wentSoFar };
    expect(await gone.of(zoe, told, held)).toEqual(new Set());
    expect(wentSoFar).not.toHaveBeenCalled();
    expect(readRecord).not.toHaveBeenCalled();
  });
});
