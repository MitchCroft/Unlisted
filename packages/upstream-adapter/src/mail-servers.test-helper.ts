import { MailServerCheck, type MailServerInUse } from '@unlisted/core';
import {
  FakeAllowedMailServers,
  FakeNameLookup,
  FakeTimers,
  RecordingLogger,
} from '@unlisted/testing';
import type { GatewayParts } from './gateway/job.js';

/** Where `localhost` leads in tests, which is where the fake mail servers listen. */
const LOOPBACK = '127.0.0.1';
/** Of the mail servers at example.org, which no test connects to. */
const PUBLIC = '198.17.0.1';

/**
 * The real check, for tests with mail servers on this machine. It allows each of them by its name, port and
 * use at the moment when a job asks, as an admin would have done before. No name goes to a real name server.
 * This is in no code that the app runs, and the app has no setting for it.
 */
export function mailServersOnLoopback(): GatewayParts['mailServers'] {
  return {
    check: (servers, stop) => {
      const allowed = new FakeAllowedMailServers();
      const names = new FakeNameLookup()
        .set('localhost', [LOOPBACK])
        .set('mail.example.org', [PUBLIC])
        .set('smtp.example.org', [PUBLIC])
        .set('imap.example.org', [PUBLIC]);
      // A job has an IPv6 address in brackets, and the admin's list has it without.
      const plain = servers.map((server) => ({
        ...server,
        host: server.host.replace(/^\[(.*)\]$/, '$1'),
      }));
      allowed.allow(...plain.filter(isOnLoopback));
      const parts = { names, allowed, timers: new FakeTimers(), logger: new RecordingLogger() };
      return new MailServerCheck(parts).check(servers, stop);
    },
  };
}

const isOnLoopback = ({ host }: MailServerInUse): boolean =>
  host === 'localhost' || host === '::1' || host.startsWith('127.');
