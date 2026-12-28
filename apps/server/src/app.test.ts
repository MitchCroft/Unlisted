import { describe, expect, it } from 'vitest';
import {
  FakeAccessRepository,
  FakeClock,
  FakeUpstreamGateway,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { buildApp } from './app.js';
import { compose } from './compose.js';
import { loadConfig } from './config.js';

function testContainer() {
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  return compose(config, {
    clock: new FakeClock(new Date('2026-12-29T01:02:03Z')),
    logger: new RecordingLogger(),
    ids: new SequentialIdGenerator(),
    upstream: new FakeUpstreamGateway(),
    accessRepository: new FakeAccessRepository(),
  });
}

describe('[deployment-health] GET /healthz', () => {
  it('answers ok and uses the injected clock', async () => {
    const app = buildApp(testContainer());
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', time: '2026-12-29T01:02:03.000Z' });
  });
});
