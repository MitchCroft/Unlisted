import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { asPersonId, Secret, type PersonId, type RequestRef } from '@unlisted/core';
import {
  FakeKnownPeople,
  FakePersonFolders,
  RecordingLogger,
  RecordingRuns,
  NEVER_STOPS,
  peopleWhoAgreed,
} from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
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
  describeGatewayContract,
  type GatewayHarness,
} from './gateway-contract.js';
import type { GatewayParts } from './job.js';
import { REAL_TIMERS } from './real-timers.test-helper.js';

// The gateway on the real pinned release: the same suite that the fake passes, and what a fake
// cannot show (docs/research/upstream-findings.md, sections 3 and 5).
const upstreamDirectory = liveUpstreamDirectory('the gateway contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = {
  name: 'Alpha Synthetic',
  email: 'privacy@alpha.example.org',
  website: 'https://alpha.example.org',
};
const BRAVO: Broker = { name: 'Bravo Synthetic', email: 'privacy@bravo.example.org' };
const CHARLIE: Broker = { name: 'Charlie Synthetic', email: 'privacy@charlie.example.org' };
const DELTA: Broker = { name: 'Delta Synthetic', email: 'privacy@delta.example.org' };
const ECHO: Broker = { name: 'Echo Synthetic', email: 'privacy@echo.example.org' };

const person = asPersonId('11111111-1111-4111-8111-111111111111');
const newPerson = asPersonId('22222222-2222-4222-8222-222222222222');
const personWithoutFolder = asPersonId('33333333-3333-4333-8333-333333333333');
const PROFILE = { name: 'Zoë Newname', email: 'zoe@example.net', place: 'australia' };

/** A disk without room: the state is written beside the old one and then moved over it. */
const DISK_FULL = `
import errno, os

def replace(*_, **__):
    raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC), 'marker')

os.replace = replace
`;

/** The person's folder is not there, as when a disk is missing, and is another one in each run. */
const NOT_MOUNTED = `
import os

name = os.urandom(8).hex()
os.environ['FDB_HOME'] = os.path.join(os.environ['FDB_HOME'], 'not-mounted', name)
`;

/** What a mail program shows of a message. */
const readMail = (raw: string): string => `
import email, email.policy, json
raw = ${JSON.stringify(raw)}.encode().replace(b'\\r\\n', b'\\n')
mail = email.message_from_bytes(raw, policy=email.policy.default)
print(json.dumps({'to': mail['To'], 'subject': mail['Subject'], 'text': mail.get_content()}))
`;

type Cleanup = Parameters<Parameters<typeof describeGatewayContract>[0]>[0];

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] the gateway on real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      let upstream: Installation;
      let onFullDisk: Installation;
      /** What the pinned release says that each broker on its list does. */
      let brokerTypes: Readonly<Record<string, string>>;

      beforeAll(() => {
        const types = join(upstreamDirectory ?? '', 'fuck_data_brokers/data/broker_types.json');
        ({ types: brokerTypes } = JSON.parse(readFileSync(types, 'utf8')) as {
          types: Record<string, string>;
        });
        upstream = installUpstream(upstreamDirectory ?? '');
        onFullDisk = installUpstream(upstreamDirectory ?? '', DISK_FULL);
      });
      afterAll(() => {
        upstream.remove();
        onFullDisk.remove();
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

      describeGatewayContract(async (cleanUp): Promise<GatewayHarness> => {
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
            return new Set(
              Object.keys(brokers).filter((key) => brokers[key]?.['business'] === true),
            );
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
      });

      it('[state-contract] what is read is what the mail server gets, in the same order', async (test) => {
        const zoe = await personWith(test.onTestFinished, ALPHA, BRAVO, CHARLIE, DELTA, ECHO);
        const [alpha, bravo, charlie, delta, echo] = await zoe.writeLetters();
        if (!alpha || !bravo || !charlie || !delta || !echo) throw new Error('Expected 5 letters');
        await zoe.receiveIdDemand(alpha);
        await zoe.receiveIdDemand(bravo);
        zoe.editState((state) => {
          const { requests, brokers } = state as typeof state & {
            brokers: Record<string, Record<string, unknown>>;
          };
          const brokerOf = ({ ref }: { ref: string }): Record<string, unknown> =>
            brokers[String(requests[ref]?.['broker'])] ?? {};
          // Its answer waits, and then upstream takes the broker off its list.
          brokerOf(bravo)['left_out'] = true;
          // Written while the list had another address, and with hidden characters in a name.
          brokerOf(charlie)['email'] = 'new-address@charlie.example.org';
          Object.assign(requests[charlie.ref] ?? {}, {
            subject: 'F\u202eirst\u0007 – Zoë',
            body: `Dear\r\n\tCh\u2066arlie\u0085\u{1f600}\n\n${'long '.repeat(300)}\n.\n  end  \n`,
          });
          brokerOf(delta)['unseen'] = true;
          Object.assign(requests[echo.ref] ?? {}, { send_refused: true });
        });

        const { waiting } = await gatewayFor({ [person]: zoe.home }).readRecord(person);
        await zoe.call('fdb_send', { accept_warning: 'yes' });

        const went = await Promise.all(
          zoe.smtp.messages.map(({ raw }) => upstream.ask(readMail(raw))),
        );
        expect(waiting.map(({ ref }) => ref)).toEqual([
          alpha.ref,
          charlie.ref,
          delta.ref,
          echo.ref,
        ]);
        expect(waiting.find(({ ref }) => ref === charlie.ref)?.to).toContain('new-address@');
        expect(waiting.filter(({ byHandOnly }) => byHandOnly).map(({ ref }) => ref)).toEqual([
          delta.ref,
        ]);
        // A mail always ends with a line break.
        const withEnd = (text: string): string => (text.endsWith('\n') ? text : `${text}\n`);
        expect(went).toEqual(
          waiting
            .filter(({ byHandOnly }) => !byHandOnly)
            .map(({ to, subject, text }) => ({ to, subject, text: withEnd(text) })),
        );
      });

      it('[state-contract] a letter that a broker sent on goes to the new address, or stays when its region does not allow it', async (test) => {
        const zoe = await personWith(test.onTestFinished, ALPHA);
        const gateway = gatewayFor({ [person]: zoe.home });
        const [letter] = await zoe.recordLetters();
        const text = 'Please send your request to dpo@alpha.example.org instead.';
        expect(await zoe.call('fdb_read_reply', { ref: letter?.ref ?? '', text })).toMatchObject({
          kind: 'moved',
        });
        const { waiting, requests } = await gateway.readRecord(person);
        expect(waiting).toMatchObject([{ ref: letter?.ref, to: 'dpo@alpha.example.org' }]);
        expect(requests).toMatchObject([
          {
            state: 'draft',
            sentAt: expect.any(Date) as Date,
            sentLetter: { subject: waiting[0]?.subject, text: waiting[0]?.text },
          },
        ]);

        // The record does not show that upstream now keeps the letter back.
        await gateway.setProfile(person, { ...PROFILE, place: 'hong_kong' }, NEVER_STOPS);
        expect((await gateway.readRecord(person)).waiting).toEqual(waiting);
        await zoe.call('fdb_send', { accept_warning: 'yes' });
        expect(zoe.delivered).toEqual([]);
      });

      it('[state-contract] any job can change what waits first, when upstream has newer broker lists', async (test) => {
        const zoe = await personWith(test.onTestFinished);
        const gateway = gatewayFor({ [person]: zoe.home });
        await zoe.call('fdb_import_brokers');
        await zoe.writeLetters({ limit: '1' });
        zoe.editState((state) => {
          const { brokers, requests } = state as typeof state & {
            brokers: Record<string, Record<string, unknown>>;
          };
          const [request] = Object.values(requests);
          Object.assign(brokers[String(request?.['broker'])] ?? {}, { email: ALPHA.email });
          Object.assign(state, { lists: 'of an older version' });
        });
        const before = await gateway.readRecord(person);
        expect(before.waiting).toMatchObject([{ to: ALPHA.email }]);

        await zoe.call('fdb_status');

        const after = await gateway.readRecord(person);
        expect(after.waiting).toHaveLength(1);
        expect(after.waiting[0]?.to).not.toBe(ALPHA.email);
        expect(after.fingerprint).not.toBe(before.fingerprint);
      });

      it('[isolation-rule-1] upstream itself makes a folder that is missing, and says nothing', async (test) => {
        // Inside the only folder that a job can change.
        const elsewhere = installUpstream(upstreamDirectory ?? '', NOT_MOUNTED);
        test.onTestFinished(elsewhere.remove);
        const zoe = await Person.create(elsewhere, test.onTestFinished);
        expect(await zoe.call('fdb_status')).toMatchObject({ you: '', requests: 0 });
        const made = readdirSync(join(zoe.home, 'not-mounted'));
        expect(made).toHaveLength(2);
        for (const folder of made) {
          expect(existsSync(join(zoe.home, 'not-mounted', folder, 'state.json'))).toBe(true);
        }
      });

      it('[isolation-rule-1] a job does not start for a folder that is missing, and nobody makes it', async (test) => {
        const zoe = await personWith(test.onTestFinished);
        const missing = join(zoe.home, '..', 'not-mounted');
        zoe.refusedByTheApp = { FDB_HOME: missing };
        await expect(zoe.call('fdb_status')).rejects.toMatchObject({
          failure: 'no-sandbox',
          message: expect.stringContaining("could not open the job's folder: ENOENT") as string,
        });
        expect(existsSync(missing)).toBe(false);
      });

      it('[upstream-contract] setProfile says when another run holds the folder, and changes nothing', async (test) => {
        const zoe = await personWith(test.onTestFinished, ALPHA);
        const letters = zoe.start('letters');
        await vi.waitFor(() => {
          expect(letters.output()).toContain('Write to them anyway? (y/N)');
        }, 10_000);
        const before = zoe.savedState;
        await expect(
          gatewayFor({ [person]: zoe.home }).setProfile(person, PROFILE, NEVER_STOPS),
        ).rejects.toMatchObject({ name: 'UpstreamError', problem: 'busy' });
        expect(zoe.savedState).toBe(before);
        letters.closeInput();
        await letters.finished;
      });

      it('[upstream-contract] setProfile says when the disk is full, and the old details stay', async (test) => {
        const zoe = await personWith(test.onTestFinished, ALPHA);
        const before = zoe.savedState;
        const gateway = gatewayFor({ [person]: zoe.home }, undefined, onFullDisk);
        await expect(gateway.setProfile(person, PROFILE, NEVER_STOPS)).rejects.toMatchObject({
          name: 'UpstreamError',
          problem: 'disk',
        });
        expect(zoe.savedState).toBe(before);
      });

      it('[upstream-contract] setProfile that is told to stop while it waits for another run ends its process', async (test) => {
        const zoe = await personWith(test.onTestFinished, ALPHA);
        const letters = zoe.start('letters');
        await vi.waitFor(() => {
          expect(letters.output()).toContain('Write to them anyway? (y/N)');
        }, 10_000);
        const before = zoe.savedState;
        const controller = new AbortController();
        const gateway = gatewayFor({ [person]: zoe.home }, undefined, undefined, () => {
          setTimeout(() => {
            controller.abort();
          }, 200);
        });
        // Not "busy", which is what upstream says when it has waited long enough.
        await expect(gateway.setProfile(person, PROFILE, controller.signal)).rejects.toMatchObject({
          name: 'UpstreamError',
          problem: 'not-finished',
          message: expect.stringContaining('told to stop') as string,
        });
        expect(controller.signal.aborted).toBe(true);
        expect(zoe.savedState).toBe(before);
        letters.closeInput();
        await letters.finished;
      });

      it('[state-contract] any reply makes upstream count a letter that waits as sent, though nobody sent it', async (test) => {
        const zoe = await personWith(test.onTestFinished, ALPHA, BRAVO);
        const gateway = gatewayFor({ [person]: zoe.home });
        const [alpha, bravo] = await zoe.writeLetters();
        if (!alpha || !bravo) throw new Error('Expected 2 letters');
        await zoe.call('fdb_read_reply', { ref: alpha.ref, text: 'We received your request.' });
        expect((await gateway.readRecord(person)).requests[0]).toMatchObject({
          state: 'acknowledged',
          sentAt: expect.any(Date) as Date,
        });

        // In one look at the mailbox: a new address, and then another mail about the same request.
        await zoe.call('fdb_mark_sent', { refs: bravo.ref });
        const from = 'privacy@bravo.example.org';
        const subject = `Re: ${bravo.ref}`;
        const moved = 'Please send your request to dpo@bravo.example.org instead.';
        zoe.receive({ from, subject, body: moved });
        zoe.receive({ from, subject, body: 'We received your request.' });
        expect(await zoe.checkInbox()).toMatchObject({
          replies: [
            { ref: bravo.ref, kind: 'moved' },
            { ref: bravo.ref, kind: 'received' },
          ],
        });
        const record = await gateway.readRecord(person);
        expect(record.waiting).toEqual([]);
        expect(record.requests[1]).toMatchObject({ state: 'acknowledged' });
        expect(zoe.delivered).toEqual([]);
      });

      it('[read-state-defensively] a mail with a very long address or Message-ID does not lock the person out', async (test) => {
        const zoe = await personWith(test.onTestFinished, ALPHA, BRAVO);
        const gateway = gatewayFor({ [person]: zoe.home });
        const [alpha, bravo] = await zoe.recordLetters();
        if (!alpha || !bravo) throw new Error('Expected 2 letters');
        const to = `${'a'.repeat(90_000)}@alpha.example.org`;
        zoe.receive({
          from: 'privacy@alpha.example.org',
          subject: `Re: ${alpha.ref}`,
          body: `Please send your request to ${to} instead.`,
        });
        const ids = [1, 2, 3].map((n) => `<${'{'.repeat(200_000)}${String(n)}@example.org>`);
        for (const messageId of ids) {
          const from = 'privacy@bravo.example.org';
          zoe.receive({ from, subject: `Re: ${bravo.ref}`, body: 'We received it.', messageId });
        }
        await zoe.checkInbox();

        const record = await gateway.readRecord(person);
        expect(record.waiting).toMatchObject([{ ref: alpha.ref, to }]);
        expect(record.mailRead).toEqual(expect.arrayContaining(ids));
        await gateway.setProfile(person, PROFILE, NEVER_STOPS);
        await zoe.call('fdb_send', { accept_warning: 'yes' });
        expect(zoe.delivered).toEqual([to]);
      });

      // Before the @, upstream takes letters and digits of every script, `_`, `.`, `+` and `-`.
      it.for([
        ['an address in another script', '日本٣', '<1@example.org>'],
        ['an address of odd characters', '__proto__.+-', '<1@example.org>'],
        ['a very long address in another script', 'é'.repeat(1_000), '<1@example.org>'],
        ['a Message-ID that looks like the record', 'dpo', '<"],"requests":{"\\u0000\\">'],
        ['a Message-ID of control characters', 'dpo', '<\0\u0007\u001b\u0085\u202e\u2028@x>'],
      ] as const)(
        '[read-state-defensively] a mail with %s does not lock the person out',
        async ([_what, name, messageId], test) => {
          const zoe = await personWith(test.onTestFinished, ALPHA);
          const [letter] = await zoe.recordLetters();
          const to = `${name}@alpha.example.org`;
          zoe.receive({
            from: 'privacy@alpha.example.org',
            subject: `Re: ${letter?.ref ?? ''}`,
            body: `Please send your request to ${to} instead.`,
            messageId,
          });
          await zoe.checkInbox();
          const record = await gatewayFor({ [person]: zoe.home }).readRecord(person);
          expect(record.waiting).toMatchObject([{ to }]);
          expect(record.mailRead).toHaveLength(1);
        },
      );

      it('[state-contract] after a change of details, upstream gives the new name beside a form text with the old one, and a move can set an answer aside', async (test) => {
        const zoe = await personWith(test.onTestFinished, ALPHA, BRAVO);
        const gateway = gatewayFor({ [person]: zoe.home });
        const [alpha, bravo] = await zoe.recordLetters();
        if (!alpha || !bravo) throw new Error('Expected 2 letters');
        const text = 'Please use our online form to submit your request.';
        await zoe.call('fdb_read_reply', { ref: alpha.ref, text });
        await zoe.receiveIdDemand(bravo);

        await gateway.setProfile(person, PROFILE, NEVER_STOPS);
        const { requests, waiting } = await gateway.readRecord(person);
        expect(requests[0]?.formText).toContain('Zoë Example');
        const forms = JSON.stringify(await zoe.call('fdb_forms'));
        expect(forms).toContain('Zoë Example');
        expect(forms).toContain('Zoë Newname');
        expect(waiting).toMatchObject([{ ref: bravo.ref, kind: 'answer' }]);

        await gateway.setProfile(person, { ...PROFILE, place: 'hong_kong' }, NEVER_STOPS);
        expect((await gateway.readRecord(person)).waiting).toEqual([]);
      });

      it('[state-contract] upstream has no way to set aside a letter that waits to go again', async (test) => {
        const zoe = await personWith(test.onTestFinished, ALPHA);
        const gateway = gatewayFor({ [person]: zoe.home });
        const [letter] = await zoe.recordLetters();
        const ref = letter?.ref ?? '';
        const text = 'Please send your request to dpo@alpha.example.org instead.';
        await zoe.call('fdb_read_reply', { ref, text });
        const { waiting } = await gateway.readRecord(person);
        expect(waiting).toHaveLength(1);
        expect(await zoe.call('fdb_skip_brokers', { text: ref })).toMatchObject({ set_aside: [] });
        // Nor by leaving out the broker.
        expect(await zoe.call('fdb_skip_brokers', { text: 'Alpha' })).toMatchObject({
          brokers: ['Alpha Synthetic'],
        });
        expect((await gateway.readRecord(person)).waiting).toEqual(waiting);
        await zoe.call('fdb_send', { accept_warning: 'yes' });
        expect(zoe.delivered).toEqual(['dpo@alpha.example.org']);
      });

      it.for([
        ['is without its requests', { 'state.json': '{"profile":null,"brokers":{}}' }],
        ['is gone, with only the copy of an earlier save', { 'state.bak': undefined }],
      ] as const)(
        '[state-contract] upstream starts over from a record that %s, so the gateway does not start it',
        async ([_what, files], test) => {
          const zoe = await personWith(test.onTestFinished, ALPHA);
          const gateway = gatewayFor({ [person]: zoe.home });
          await zoe.recordLetters();
          const record = join(zoe.home, 'state.json');
          if ('state.json' in files) writeFileSync(record, files['state.json']);
          else rmSync(record);
          expect(existsSync(join(zoe.home, 'state.bak'))).toBe(true);
          const before = zoe.savedState;
          await expect(gateway.setProfile(person, PROFILE, NEVER_STOPS)).rejects.toMatchObject({
            problem: 'unreadable-record',
          });
          expect(zoe.savedState).toBe(before);

          expect(await zoe.call('fdb_status')).toMatchObject({ you: '', requests: 0 });
        },
      );

      it('[upstream-contract] upstream refuses a damaged record too, so no job starts over from it', async (test) => {
        const zoe = await personWith(test.onTestFinished, ALPHA);
        const gateway = gatewayFor({ [person]: zoe.home });
        const broken = zoe.savedState.slice(0, -10);
        writeFileSync(join(zoe.home, 'state.json'), broken);
        expect(await zoe.refusal('fdb_status')).toContain('cannot be read');
        const refused = { problem: 'unreadable-record' };
        await expect(gateway.setProfile(person, PROFILE, NEVER_STOPS)).rejects.toMatchObject(
          refused,
        );
        await expect(gateway.readRecord(person)).rejects.toMatchObject(refused);
        expect(zoe.savedState).toBe(broken);
      });
    },
  );
