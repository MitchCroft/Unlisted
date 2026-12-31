import type { UpstreamGateway } from '@unlisted/core';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { NotImplementedError } from './not-implemented.js';

/** For `main.ts` until #170 gives the real one what it needs. Every method refuses. */
export function stubUpstreamGateway(): UpstreamGateway {
  const refuse = (): Promise<never> => Promise.reject(new NotImplementedError('Running upstream'));
  const ignore = (): void => undefined;
  return new SubprocessUpstreamGateway({
    folders: { open: refuse },
    client: { withSession: refuse },
    inherited: {},
    runs: { starts: () => undefined, ended: () => undefined },
    logger: { debug: ignore, info: ignore, warn: ignore, error: ignore },
    mailCertificates: '/etc/ssl/certs/ca-certificates.crt',
    mailServers: { check: refuse },
    mailCheck: { ask: refuse },
    people: { find: refuse },
    timers: { now: () => 0, after: () => ignore },
  });
}
