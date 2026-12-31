import { MailServerCheck } from '@unlisted/core';
import {
  FakeAllowedMailServers,
  FakeNameLookup,
  FakeTimers,
  RecordingLogger,
} from '@unlisted/testing';
import type { GatewayParts } from './gateway/job.js';

/** Where the fake mail servers listen. */
export const LOOPBACK = '127.0.0.1';
/** Of mail servers on the internet, which no test connects to. */
const PUBLIC = '198.17.0.1';

/**
 * The real check, for tests with mail servers on this machine. It allows each of them by its name, port and
 * use when a job asks, as an admin would have done before. No real name server is asked. It is in no code
 * that the app runs, and the app has no setting for it.
 *
 * `names` says where the names of this machine lead. The name itself stays the one that the certificate of
 * the mail server has to fit.
 */
export function mailServersOnLoopback(
  names: Readonly<Record<string, string>> = { localhost: LOOPBACK },
): GatewayParts['mailServers'] {
  const lookup = new FakeNameLookup();
  for (const name of ['mail', 'smtp', 'imap']) lookup.set(`${name}.example.org`, [PUBLIC]);
  // Upstream refuses this one by its name, before it connects.
  lookup.set('smtp-mail.outlook.com', [PUBLIC]);
  for (const [name, address] of Object.entries(names)) lookup.set(name, [address]);
  const isHere = (host: string): boolean =>
    names[host] !== undefined || host === '::1' || host.startsWith('127.');
  return {
    check: (servers, stop) => {
      // A job has an IPv6 address in brackets, and an admin's list has it without.
      const plain = servers.map((server) => ({
        ...server,
        host: server.host.replace(/^\[(.*)\]$/, '$1'),
      }));
      return new MailServerCheck({
        names: lookup,
        allowed: new FakeAllowedMailServers().allow(...plain.filter(({ host }) => isHere(host))),
        timers: new FakeTimers(),
        logger: new RecordingLogger(),
      }).check(servers, stop);
    },
  };
}
