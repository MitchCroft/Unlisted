import { writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { asPersonId } from '@unlisted/core';
import {
  FakeTimers,
  HELD,
  peopleWhoAgreed,
  RecordingLogger,
  RecordingRuns,
} from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { UpstreamMcpClient } from '../mcp/index.js';
import { installUpstream, Person, type Broker, type Installation } from '../person.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { NO_COMMANDS } from '../no-commands.test-helper.js';

// Upstream can file mail into folders of its own. The app promises people that it only reads, so a job never
// does (docs/research/upstream-findings.md, section 7), on the real pinned release: see
// docs/upstream/versioning.md.
const upstreamDirectory = liveUpstreamDirectory('the test that a check leaves the mailbox alone', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const broker = (name: string): Broker => ({
  name: `${name} Synthetic`,
  email: `privacy@${name.toLowerCase()}.example.net`,
});
const BROKERS = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map(broker);
const ZOE = asPersonId('11111111-1111-4111-8111-111111111111');
const SPAM = '[Gmail]/Spam';
/** Upstream files the letters of a request in this state, when it may. */
const FILED_AS_DONE = 'Data brokers/done';

/** All that a client needs to read mail. None of it changes anything, not even what was read. */
const ONLY_READS = [
  /^CAPABILITY$/,
  /^LOGIN /,
  /^LIST "" "?\*"?$/,
  /^EXAMINE /,
  /^SEARCH SINCE /,
  /^FETCH [\d,]+ \((?:INTERNALDATE )?BODY\.PEEK\[/,
  /^CLOSE$/,
  /^LOGOUT$/,
];

describe.skipIf(upstreamDirectory === undefined)(
  '[mail-contract] the mailbox after a check (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    let upstream: Installation;

    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    /** Somebody with answers of several kinds, in the inbox and in the spam folder. */
    async function withAnswers({ onTestFinished }: TestContext): Promise<Person> {
      const zoe = await Person.create(upstream, onTestFinished, { brokers: BROKERS });
      const [alpha, bravo, charlie, delta] = await zoe.recordLetters();
      const answer = (number: number, ref: string | undefined, body: string, folder?: string) => {
        zoe.receive(
          { from: BROKERS[number]?.email ?? '', subject: `Re: [${ref ?? ''}]`, body },
          folder,
        );
      };
      answer(0, alpha?.ref, 'Your personal data has been deleted.');
      answer(1, bravo?.ref, 'We have received your request.');
      answer(2, charlie?.ref, 'Please send a copy of your government-issued photo ID.');
      answer(3, delta?.ref, 'Your personal data has been deleted.', SPAM);
      zoe.receive({ from: 'friend@example.org', subject: 'Lunch', body: 'At noon?' });
      return zoe;
    }

    /** As `sort on` of upstream saves it. */
    const saveThatItFiles = (zoe: Person): void => {
      writeFileSync(
        join(zoe.home, 'mail.json'),
        JSON.stringify({ sort: { enabled: true, parent: 'Data brokers' } }),
      );
    };

    it('is as it was before, and upstream asked for nothing that could change it', async (test) => {
      const zoe = await withAnswers(test);
      const before = zoe.imap.contents;
      const gateway = new SubprocessUpstreamGateway({
        folders: { open: () => Promise.resolve(zoe.home) },
        client: new UpstreamMcpClient({ command: upstream.mcp, logger: new RecordingLogger() }),
        // As if an admin had set it for the app.
        commands: NO_COMMANDS,
        inherited: { PATH: '/usr/bin:/bin', FDB_SORT: 'on', FDB_SORT_FOLDER: 'Filed' } as object,
        runs: new RecordingRuns(),
        logger: new RecordingLogger(),
        mailCertificates: zoe.certificates,
        mailServers: mailServersOnLoopback(),
        mailCheck: upstream.mailCheck(zoe.certificates),
        people: peopleWhoAgreed(ZOE),
        timers: new FakeTimers(),
      });

      const { replies } = await gateway.readReplies(ZOE, zoe.mailbox, HELD);

      expect(replies).toHaveLength(4);
      expect(zoe.imap.contents).toEqual(before);
      expect(zoe.imap.talk.filter((line) => !ONLY_READS.some((reads) => reads.test(line)))).toEqual(
        [],
      );
      expect(zoe.imap.talk).toContain('EXAMINE "[Gmail]/Spam"');
      expect(zoe.savedState).not.toContain('sort_seen');
    });

    it('is as it was before also when settings in the folder ask upstream to file mail', async (test) => {
      const zoe = await withAnswers(test);
      saveThatItFiles(zoe);
      const before = zoe.imap.contents;

      const answer = await zoe.checkInbox();

      expect(answer).toMatchObject({ new_replies: 4 });
      expect(answer).not.toHaveProperty('filed');
      expect(zoe.imap.contents).toEqual(before);
      expect(zoe.imap.talk.filter((line) => !ONLY_READS.some((reads) => reads.test(line)))).toEqual(
        [],
      );
      expect(await zoe.call('fdb_status')).toMatchObject({
        auto_sort: expect.stringMatching(/^off /) as string,
      });
    });

    it('would not be the same without the setting of the app, so these tests can see it', async (test) => {
      const zoe = await withAnswers(test);
      saveThatItFiles(zoe);
      // Empty is as good as not set.
      zoe.refusedByTheApp = { FDB_SORT: '' };

      expect(await zoe.checkInbox()).toMatchObject({ new_replies: 4, filed: 3 });

      expect(zoe.imap.talk).toContain(`CREATE "${FILED_AS_DONE}"`);
      expect(zoe.imap.talk.filter((line) => line.startsWith('UID MOVE '))).toHaveLength(3);
      expect(zoe.imap.contents).toMatchObject([
        { name: 'INBOX', messages: [{}, {}] },
        { name: SPAM, messages: [] },
        { name: 'Data brokers' },
        { name: FILED_AS_DONE, messages: [{}, {}] },
        { name: 'Data brokers/acknowledged', messages: [{}] },
      ]);
    });
  },
);
