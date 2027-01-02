import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { asPersonId, Secret, type PersonId, type RequestRef } from '@unlisted/core';
import {
  FakeKnownPeople,
  FakePersonFolders,
  RecordingLogger,
  RecordingRuns,
  peopleWhoAgreed,
} from '@unlisted/testing';
import { afterAll, beforeAll } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { SubprocessCommands } from '../not-covered/upstream-commands.js';
import { UpstreamMcpClient } from '../mcp/index.js';
import {
  installUpstream,
  Person,
  type Broker,
  type Installation,
  type RawState,
} from '../person.test-helper.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { LARGEST_RECORD } from '../state/state-file.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { endingConsent } from './ending-consent.test-helper.js';
import {
  BROKER_MAILS,
  BROKER_WRITES,
  UNKNOWN_PLACE,
  type CreateGatewayHarness,
  type GatewayHarness,
} from './gateway-contract.js';
import type { GatewayParts } from './job.js';
import { REAL_TIMERS } from './real-timers.test-helper.js';

// The gateway on the real pinned release. Its tests are in several files, because GitHub can only run
// whole files at the same time: `live-upstream.test.ts`, and `contract-*-live-upstream.test.ts` for the
// suite that the fake passes too.
export const upstreamDirectory = liveUpstreamDirectory('the gateway contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

export const ALPHA: Broker = {
  name: 'Alpha Synthetic',
  email: 'privacy@alpha.example.org',
  website: 'https://alpha.example.org',
};
export const BRAVO: Broker = { name: 'Bravo Synthetic', email: 'privacy@bravo.example.org' };
export const CHARLIE: Broker = { name: 'Charlie Synthetic', email: 'privacy@charlie.example.org' };
export const DELTA: Broker = { name: 'Delta Synthetic', email: 'privacy@delta.example.org' };
export const ECHO: Broker = { name: 'Echo Synthetic', email: 'privacy@echo.example.org' };

export const person = asPersonId('11111111-1111-4111-8111-111111111111');
export const newPerson = asPersonId('22222222-2222-4222-8222-222222222222');
export const personWithoutFolder = asPersonId('33333333-3333-4333-8333-333333333333');
export const PROFILE = { name: 'Zoë Newname', email: 'zoe@example.net', place: 'australia' };

type Cleanup = Parameters<CreateGatewayHarness>[0];

export interface LiveGateway {
  readonly upstream: Installation;
  readonly personWith: (cleanUp: Cleanup, ...brokers: Broker[]) => Promise<Person>;
  readonly gatewayFor: (
    paths: Partial<Record<PersonId, string>>,
    folders?: { open(personId: PersonId): Promise<unknown> },
    installation?: Installation,
    whenStarted?: () => void,
    mailCertificates?: string,
    people?: GatewayParts['people'],
    commands?: GatewayParts['commands'],
  ) => SubprocessUpstreamGateway;
  readonly createHarness: CreateGatewayHarness;
}

/** For inside a `describe`: what is there for all tests of the gateway, in whichever file they are. */
export function useLiveGateway(): LiveGateway {
  let upstream: Installation;
  /** What the pinned release says that each broker on its list does. */
  let brokerTypes: Readonly<Record<string, string>>;

  beforeAll(() => {
    const types = join(upstreamDirectory ?? '', 'fuck_data_brokers/data/broker_types.json');
    ({ types: brokerTypes } = JSON.parse(readFileSync(types, 'utf8')) as {
      types: Record<string, string>;
    });
    upstream = installUpstream(upstreamDirectory ?? '');
  });
  afterAll(() => {
    upstream.remove();
  });

  const personWith = (cleanUp: Cleanup, ...brokers: Broker[]): Promise<Person> =>
    Person.create(upstream, cleanUp, { brokers });

  function gatewayFor(
    paths: Partial<Record<PersonId, string>>,
    folders: { open(personId: PersonId): Promise<unknown> } = {
      open: () => Promise.resolve(),
    },
    installation = upstream,
    whenStarted: () => void = () => undefined,
    mailCertificates = '/etc/ssl/certs/ca-certificates.crt',
    people: GatewayParts['people'] = peopleWhoAgreed(person, newPerson),
    commands: GatewayParts['commands'] = new SubprocessCommands(installation.run),
  ): SubprocessUpstreamGateway {
    const client = new UpstreamMcpClient({
      command: installation.mcp,
      logger: new RecordingLogger(),
    });
    return new SubprocessUpstreamGateway({
      folders: {
        open: async (personId) => {
          await folders.open(personId);
          return paths[personId] ?? '';
        },
      },
      client: {
        withSession: (job, work, stop) =>
          client.withSession(
            job,
            (session) => {
              whenStarted();
              return work(session);
            },
            stop,
          ),
      },
      commands,
      inherited: { PATH: '/usr/bin:/bin' },
      runs: new RecordingRuns(),
      logger: new RecordingLogger(),
      mailCertificates,
      mailServers: mailServersOnLoopback(),
      mailCheck: installation.mailCheck(mailCertificates),
      people,
      timers: REAL_TIMERS,
    });
  }

  const createHarness = async (cleanUp: Cleanup): Promise<GatewayHarness> => {
    const zoe = await personWith(cleanUp, ALPHA, BRAVO);
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-people-')));
    cleanUp(() => {
      rmSync(root, { recursive: true });
    });
    const paths: Record<PersonId, string> = {
      [person]: zoe.home,
      [newPerson]: join(root, 'new'),
      [personWithoutFolder]: join(root, 'none'),
    };
    mkdirSync(join(root, 'new'), { mode: 0o700 });
    const folders = new FakePersonFolders(
      new FakeKnownPeople().add(person, newPerson, personWithoutFolder),
    );
    await folders.setUp();
    await folders.create(person);
    await folders.create(newPerson);
    const reply = (ref: RequestRef, text: string): Promise<unknown> =>
      zoe.call('fdb_read_reply', { ref, text });
    const domainOf = (ref: RequestRef): string => {
      const { requests, brokers } = zoe.rawState();
      const { email } = brokers[String(requests[ref]?.['broker'])] ?? {};
      return String(email).split('@')[1] ?? '';
    };
    let login = zoe.mailbox;
    let onStart: (() => void) | undefined;
    const { people, consentEndsAfter } = endingConsent([person, newPerson], () => {
      return zoe.delivered.length;
    });
    return {
      gateway: gatewayFor(
        paths,
        folders,
        undefined,
        () => {
          onStart?.();
          onStart = undefined;
        },
        zoe.certificates,
        people,
      ),
      consentEndsAfter,
      whileNextJobRuns: (doThis) => {
        onStart = doThis;
      },
      person,
      newPerson,
      personWithoutFolder,
      loseFolder: () => {
        folders.lose(person);
        rmSync(zoe.home, { recursive: true });
      },
      hasFolder: (personId) => existsSync(paths[personId] ?? ''),
      writeLetters: async () => {
        await zoe.writeLetters();
      },
      letterWent: async (ref) => {
        await zoe.call('fdb_mark_sent', { refs: ref });
      },
      brokerAsksFor: async (what, ref) => {
        const domain = domainOf(ref);
        await reply(
          ref,
          {
            'an ID': BROKER_WRITES['asks for an ID'],
            'their form': BROKER_WRITES['asks for its form'],
            'another address': `Please send your request to dpo@${domain} instead.`,
          }[what],
        );
      },
      addBroker: (name) => {
        const domain = `${name.toLowerCase().replaceAll(' ', '-')}.example.org`;
        return zoe.addBroker({ name, email: `privacy@${domain}` });
      },
      publishBrokerList: () => undefined,
      isPeopleSearch: (brokerKey) => brokerTypes[brokerKey] === 'people-search',
      sellersOfWorkContacts: () => {
        const saved = readFileSync(join(root, 'new', 'state.json'), 'utf8');
        const { brokers } = JSON.parse(saved) as RawState;
        return new Set(Object.keys(brokers).filter((key) => brokers[key]?.['business'] === true));
      },
      chosePlaceOfNewerVersion: () => {
        zoe.editState((state) => {
          Object.assign((state as unknown as { profile: object }).profile, {
            place: UNKNOWN_PLACE,
          });
        });
        return Promise.resolve();
      },
      lawOfNewerVersion: (ref) => {
        const { law } = zoe.rawState().requests[ref] ?? {};
        const change = (to: unknown): void => {
          zoe.editState(({ requests }) => Object.assign(requests[ref] ?? {}, { law: to }));
        };
        change('atlantis_dpa');
        return () => {
          change(law);
        };
      },
      waitingTimeIsOver: () => {
        zoe.editState(({ requests }) => {
          for (const request of Object.values(requests)) {
            for (const time of ['sent_at', 'due_at', 'reminded', 'notice_due']) {
              if (request[time]) request[time] = Number(request[time]) - 40 * 24 * 60 * 60;
            }
          }
        });
      },
      sendAll: async () => {
        const before = zoe.delivered.length;
        await zoe.call('fdb_send', { accept_warning: 'yes' });
        return zoe.delivered.slice(before).map(String);
      },
      mailbox: () => login,
      mailFails: async (how) => {
        if (how === 'wrong-password') login = { ...login, password: new Secret('an old one') };
        else await Promise.all([zoe.smtp.stop(), zoe.imap.stop()]);
      },
      mailServerRefuses: async (containing) => {
        await zoe.replaceSmtp({
          recipientAnswer: (address) =>
            address.includes(containing) ? '550 5.1.1 No such address' : undefined,
        });
        login = zoe.mailbox;
      },
      mailServerRefusesSender: async () => {
        await zoe.replaceSmtp({ senderAnswer: '553 5.7.1 Sender address rejected' });
        login = zoe.mailbox;
      },
      mailServerIsWell: async () => {
        await zoe.replaceSmtp({});
        login = zoe.mailbox;
      },
      delivered: () => zoe.delivered.map(String),
      brokerWrites: (what, ref) => {
        const domain = domainOf(ref);
        zoe.receive({
          from: `privacy@${domain}`,
          subject: `Re: ${ref}`,
          body: BROKER_MAILS[what],
        });
      },
      brokerSpoilsRecord: async (ref) => {
        // Almost as large as the app reads, as after many years. Upstream itself has no limit.
        zoe.editState((state) => {
          const room = LARGEST_RECORD - JSON.stringify(state).length - 200_000;
          Object.assign(state, { read: [`<${'m'.repeat(room)}@example.com>`] });
        });
        // It writes the record its own way, which is another one for the app.
        await zoe.call('fdb_status');
        zoe.receive({
          from: `privacy@${domainOf(ref)}`,
          subject: `Re: ${ref}`,
          body: BROKER_MAILS.done,
          messageId: `<${'n'.repeat(400_000)}@example.com>`,
        });
        return () => {
          zoe.imap.empty('INBOX');
        };
      },
    };
  };

  return {
    get upstream() {
      return upstream;
    },
    personWith,
    gatewayFor,
    createHarness,
  };
}
