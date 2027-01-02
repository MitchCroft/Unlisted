import { MailServerCheck } from '@unlisted/core';
import type * as UpstreamAdapter from '@unlisted/upstream-adapter';
import {
  FakeAllowedMailServers,
  FakeNameLookup,
  FakePersonFolders,
  FakePersonRepository,
  FakeTimers,
  RecordingLogger,
  RecordingRuns,
} from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findJobLimitsHere, jobAdaptersFor } from './compose.js';
import { loadConfig, type Environment } from './config.js';

/** All data is synthetic. */
const adapter = vi.hoisted(() => ({
  upstreamMcpCommand: vi.fn<typeof UpstreamAdapter.upstreamMcpCommand>(),
  checkSandbox: vi.fn<typeof UpstreamAdapter.checkSandbox>(),
  mailCheck: vi.fn<(options: unknown) => void>(),
  gateway: vi.fn<(parts: unknown) => void>(),
}));
vi.mock('@unlisted/upstream-adapter', async (importOriginal) => {
  const real = await importOriginal<typeof UpstreamAdapter>();
  class SubprocessMailCheck extends real.SubprocessMailCheck {
    constructor(options: ConstructorParameters<typeof real.SubprocessMailCheck>[0]) {
      super(options);
      adapter.mailCheck(options);
    }
  }
  class SubprocessUpstreamGateway extends real.SubprocessUpstreamGateway {
    constructor(parts: ConstructorParameters<typeof real.SubprocessUpstreamGateway>[0]) {
      super(parts);
      adapter.gateway(parts);
    }
  }
  const { checkSandbox, upstreamMcpCommand } = adapter;
  return {
    ...real,
    checkSandbox,
    upstreamMcpCommand,
    SubprocessMailCheck,
    SubprocessUpstreamGateway,
  };
});
beforeEach(() => {
  vi.resetAllMocks();
});

const configFor = (settings: Environment) =>
  loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/made-up-folder',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    ...settings,
  });

/** What everything of upstream is started with. */
function upstreamFor(settings: Environment) {
  const people = new FakePersonRepository();
  const needs = {
    people,
    folders: new FakePersonFolders(people),
    runs: new RecordingRuns(),
    logger: new RecordingLogger(),
    timers: new FakeTimers(),
    mailServers: new MailServerCheck({
      names: new FakeNameLookup(),
      allowed: new FakeAllowedMailServers(),
      timers: new FakeTimers(),
      logger: new RecordingLogger(),
    }),
  };
  const gateway = jobAdaptersFor(configFor(settings)).createGateway(needs);
  return { gateway, needs, upstream: adapter.upstreamMcpCommand.mock.calls[0]?.[0] };
}

describe('[isolation-rule-5] what the jobs are started with', () => {
  it('is what the settings say, and the ports of the app itself', () => {
    expect(upstreamFor({}).upstream).toEqual({
      python: '/usr/bin/python3',
      packageFolder: '/opt/unlisted/upstream',
      ownPorts: [3000],
      acceptWeaker: false,
    });
  });

  it('is what somebody has changed', () => {
    const settings = {
      JOB_PYTHON: '/made-up/python',
      UPSTREAM_FOLDER: '/made-up/upstream',
      JOB_ISOLATION: 'weaker',
      PORT: '8080',
      DATABASE_URL: 'postgres://app@db.example.org:6543/x',
    };
    expect(upstreamFor(settings).upstream).toEqual({
      python: '/made-up/python',
      packageFolder: '/made-up/upstream',
      ownPorts: [8080, 6543],
      acceptWeaker: true,
    });
  });

  it('is the same for the check of a mail server, with nothing else of the environment', () => {
    const { needs, upstream } = upstreamFor({ TZ: 'UTC', MAIL_CERTIFICATES: '/made-up.crt' });
    const inherited = { TZ: 'UTC' };
    expect(adapter.mailCheck).toHaveBeenCalledExactlyOnceWith({
      upstream,
      inherited,
      certificates: '/made-up.crt',
      mailServers: needs.mailServers,
      temporaryFolder: expect.stringMatching(/^\//) as unknown,
    });
    expect(adapter.gateway).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ...needs, inherited, mailCertificates: '/made-up.crt' }),
    );
  });

  it('[job-cycle] has nothing but what the jobs use', () => {
    const { gateway } = upstreamFor({});
    // Which job gets what of it is in `worker/writing-gateway.ts`.
    expect(Object.keys(gateway).sort()).toEqual([
      'addReply',
      'listForms',
      'listNotCovered',
      'markSent',
      'prepare',
      'readRecord',
      'readReplies',
      'reportForm',
      'sendQueued',
      'setAside',
      'setProfile',
    ]);
  });

  it('[start-check] is where an admin gets to know that the program is missing', async () => {
    const folder = '/made-up-folder-that-is-not-there';
    const { checkUpstream } = jobAdaptersFor(configFor({ UPSTREAM_FOLDER: folder }));
    const error: unknown = await checkUpstream().catch((reason: unknown) => reason);
    expect(error).toMatchObject({ problemCode: 'JOB-05' });
    expect(String(error)).not.toContain(folder);
  });

  it('is what the check of the limits uses too', async () => {
    adapter.checkSandbox.mockResolvedValue({ outcome: 'failed', reason: 'made-up' });
    await findJobLimitsHere(configFor({ JOB_PYTHON: '/made-up/python' }));
    expect(adapter.checkSandbox).toHaveBeenCalledWith({
      python: '/made-up/python',
      acceptWeaker: false,
    });
  });
});
