import { describe, expect, it } from 'vitest';
import {
  FakeAccessRepository,
  FakeAllowedMailServers,
  FakeClock,
  FakeJobRepository,
  FakeNameLookup,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { compose, type Adapters } from './compose.js';
import { loadConfig } from './config.js';

const config = loadConfig({
  BASE_URL: 'https://unlisted.example.org',
  DATA_ROOT: '/data',
  SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
});

const adapters = {
  clock: new FakeClock(),
  logger: new RecordingLogger(),
  ids: new SequentialIdGenerator(),
  jobRepository: new FakeJobRepository(),
  accessRepository: new FakeAccessRepository(),
  names: new FakeNameLookup().set('mail.home', ['192.168.1.10']),
} satisfies Adapters;

const atHome = { host: 'mail.home', port: 587, use: 'sending' } as const;

describe('[outbound-urls] the mail servers that the app may use', () => {
  it('has none on a private network as long as nobody can allow one', async () => {
    const { mailServers } = compose(config, adapters);
    expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
  });

  it('asks the list of allowed servers once there is one', async () => {
    const allowedMailServers = new FakeAllowedMailServers().allow(atHome);
    const { mailServers } = compose(config, { ...adapters, allowedMailServers });
    expect(await mailServers.check([atHome])).toMatchObject({ usable: true });
  });
});
