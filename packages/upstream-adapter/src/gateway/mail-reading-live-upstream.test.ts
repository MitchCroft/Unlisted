import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LargeRecords, Secret, type Job } from '@unlisted/core';
import { EVERY_BROKER, FakeTimers, HELD, NEVER_STOPS, RecordingLogger } from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { StateFileSizes } from '../state/record-sizes.js';
import { LIVE_TEST_LIMIT_MS } from '../live-upstream.test-helper.js';
import {
  diskFullAfter,
  installUpstream,
  Person,
  type Installation,
} from '../person.test-helper.js';
import {
  ALPHA,
  BRAVO,
  CHARLIE,
  FAST,
  NOTHING_WENT,
  person,
  upstreamDirectory,
  useLiveMail,
} from './mail-live-upstream.test-helper.js';

// What stops a job with mail, and reading the mailbox.
/** Upstream is killed right after it saved what it read. */
const KILLED_AFTER_READING = `
import imaplib, os, signal
login, replace = imaplib.IMAP4.login, os.replace

def then_last(*args, **more):
    answer = login(*args, **more)
    os.replace = last
    return answer

def last(source, target, **more):
    replace(source, target, **more)
    if str(target).endswith('state.json'):
        os.kill(os.getpid(), signal.SIGKILL)

imaplib.IMAP4.login = then_last
`;
/** The same, and only half of it is saved. */
const KILLED_WITH_HALF_SAVED = KILLED_AFTER_READING.replace(
  '    replace(source, target, **more)\n',
  `    if str(target).endswith('state.json'):
        with open(source, 'r+b') as file:
            file.truncate(os.path.getsize(source) // 2)
    replace(source, target, **more)
`,
);

/** The same between the two files of a save: the record that it replaces is kept, and still in place. */
const KILLED_BEFORE_REPLACING = KILLED_AFTER_READING.replace(
  '    replace(source, target, **more)\n    if',
  '    if',
).concat(`
def last(source, target, **more):
    if str(target).endswith('state.json'):
        os.kill(os.getpid(), signal.SIGKILL)
    replace(source, target, **more)
`);
/** Notes which of the two files upstream puts in place, one after the other, and what is in them. */
const SAVES_NOTED = `
import hashlib, os
replace = os.replace

def noted(source, target, **more):
    folder, name = os.path.split(str(target))
    if name.startswith('state.'):
        with open(source, 'rb') as file, open(os.path.join(folder, 'saves'), 'a') as saves:
            saves.write(name + ' ' + hashlib.sha256(file.read()).hexdigest() + '\\n')
    replace(source, target, **more)

os.replace = noted
`;

const NOTHING_READ = { replies: [], unconfirmed: [], takenAsSent: [], foldersNotFound: [] };

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] mail on real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      const live = useLiveMail();
      const { personWith, relayed } = live;
      let fullAfterMail: Installation;
      let fullOnce: Installation;
      let killedAfterReading: Installation;
      let killedWithHalfSaved: Installation;
      let killedBeforeReplacing: Installation;
      let savesNoted: Installation;

      beforeAll(() => {
        const directory = upstreamDirectory ?? '';
        fullAfterMail = installUpstream(directory, FAST + diskFullAfter('imaplib.IMAP4', 'login'));
        fullOnce = installUpstream(directory, FAST + diskFullAfter('imaplib.IMAP4', 'login', 1));
        killedAfterReading = installUpstream(directory, KILLED_AFTER_READING);
        killedWithHalfSaved = installUpstream(directory, KILLED_WITH_HALF_SAVED);
        killedBeforeReplacing = installUpstream(directory, KILLED_BEFORE_REPLACING);
        savesNoted = installUpstream(directory, FAST + SAVES_NOTED);
      });
      afterAll(() => {
        for (const { remove } of [
          fullAfterMail,
          fullOnce,
          killedAfterReading,
          killedWithHalfSaved,
          killedBeforeReplacing,
          savesNoted,
        ]) {
          remove();
        }
      });

      it('[failure-contract] stops at a sending limit, with that letter not gone', async (test) => {
        const { zoe, letters, send } = await personWith(test, [ALPHA, BRAVO]);
        await zoe.replaceSmtp({ limitSubjectsContaining: letters[1]?.ref ?? '' });
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[0]?.ref }],
          stopped: 'sending-limit',
          mayHaveGone: 'none',
          stoppedAt: { ref: letters[1]?.ref },
        });
      });

      it('[failure-contract] does not call it a sending limit when the mail server only postpones one address, and the others go once that letter is off the queue', async (test) => {
        const { zoe, letters, send, gateway, logger } = await personWith(test, [
          ALPHA,
          BRAVO,
          CHARLIE,
        ]);
        const bravo = letters[1]?.ref ?? '';
        await zoe.replaceSmtp({
          recipientAnswer: (address) =>
            address === BRAVO.email
              ? '450 4.1.2 marker: Recipient address rejected: Domain not found'
              : undefined,
        });
        const atBravo = {
          stopped: 'refused-for-now',
          mayHaveGone: 'none',
          stoppedAt: { ref: bravo },
        };
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[0]?.ref }],
          ...atBravo,
        });
        expect(await send()).toEqual({ ...NOTHING_WENT, ...atBravo });
        const letter = (await gateway.readRecord(person)).waiting.find(({ ref }) => ref === bravo);
        if (letter === undefined) throw new Error('Expected the letter');
        await gateway.setAside(person, letter, NEVER_STOPS);
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[2]?.ref }],
          mayHaveGone: 'none',
        });
        expect(logger.contains('marker')).toBe(false);
      });

      it.for([
        ['454 4.7.0 Temporary authentication failure', 'sending-limit'],
        ['421 4.7.0 Try again later', 'sending-limit'],
        ['550 5.7.0 Too many login attempts, try again later', 'sending-limit'],
        ['534 5.7.9 Application-specific password required', 'wrong-password'],
        ['535 5.7.8 Not accepted', 'wrong-password'],
      ] as const)(
        '[failure-contract] a login that gets "%s" stops with %s',
        async ([loginAnswer, stopped], test) => {
          const { zoe, send } = await personWith(test, [ALPHA]);
          await zoe.replaceSmtp({ loginAnswer });
          expect(await send()).toEqual({ ...NOTHING_WENT, stopped, mayHaveGone: 'none' });
        },
      );

      it('[failure-contract] stops at an address that the mail server cannot take, and the others go once that letter is off the queue', async (test) => {
        const { zoe, letters, send, gateway } = await personWith(test, [ALPHA, BRAVO, CHARLIE]);
        const bravo = letters[1]?.ref ?? '';
        zoe.editState(({ requests, brokers }) => {
          Object.assign(brokers[String(requests[bravo]?.['broker'])] ?? {}, {
            email: 'datenschütz@bravo.example.org',
          });
        });
        const stopped = 'address-not-supported';
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[0]?.ref }],
          stopped,
          mayHaveGone: 'none',
          stoppedAt: { ref: bravo },
        });
        // Upstream comes to it again each time.
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          stopped,
          mayHaveGone: 'none',
          stoppedAt: { ref: bravo },
        });
        const letter = (await gateway.readRecord(person)).waiting.find(({ ref }) => ref === bravo);
        if (letter === undefined) throw new Error('Expected the letter');
        await gateway.setAside(person, letter, NEVER_STOPS);
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[2]?.ref }],
          mayHaveGone: 'none',
        });
        expect(zoe.delivered).toEqual([ALPHA.email, CHARLIE.email]);
      });

      it('[failure-contract] says when another run holds the folder, and changes nothing', async (test) => {
        const { zoe, gateway, send } = await personWith(test, [ALPHA]);
        await zoe.addBroker(BRAVO);
        const letters = zoe.start('letters');
        await vi.waitFor(() => {
          expect(letters.output()).toContain('Write to them anyway? (y/N)');
        }, 10_000);
        const before = zoe.savedState;
        expect(await send()).toEqual({ ...NOTHING_WENT, stopped: 'busy', mayHaveGone: 'none' });
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          stopped: 'busy',
        });
        expect(zoe.savedState).toBe(before);
        expect(zoe.delivered).toEqual([]);
        letters.closeInput();
        await letters.finished;
      });

      it('[failure-contract] says when it does not trust the mail server, and gives it no password', async (test) => {
        const { zoe, gateway, send } = await personWith(test, [ALPHA]);
        // The certificates of others.
        const { certificates } = await Person.create(live.upstream, test.onTestFinished);
        writeFileSync(zoe.certificates, readFileSync(certificates));
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          stopped: 'bad-certificate',
          mayHaveGone: 'none',
        });
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          stopped: 'bad-certificate',
        });
        expect(zoe.delivered).toEqual([]);
      });

      it('[mail-contract] keeps nothing of a read that could not be saved, and reads the same mail the next time', async (test) => {
        const { zoe, gateway, letters } = await personWith(test, [ALPHA], fullAfterMail);
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        const before = zoe.savedState;
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          stopped: 'disk-full',
        });
        expect(zoe.savedState).toBe(before);
        expect(await zoe.checkInbox()).toMatchObject({ replies: [{ ref, kind: 'received' }] });
      });

      it('[mail-contract] tells of a reply that upstream recorded but left out of its answer, because it could not write the draft', async (test) => {
        const { zoe, gateway, letters } = await personWith(test, [ALPHA], fullOnce);
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        const body = 'Please send a copy of your government-issued photo ID.';
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body });
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          replies: [{ ref, kind: 'wants_id' }],
        });
        expect((await gateway.readRecord(person)).waiting).toEqual([]);
        // It is read by now, so no later look tells of it.
        expect(await zoe.checkInbox()).toMatchObject({ new_replies: 0 });
      });

      it('[mail-contract] says for how much mail it was cut off after upstream had counted it as read', async (test) => {
        const { zoe, gateway, letters } = await personWith(test, [ALPHA], killedAfterReading);
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        zoe.receive({ from: ALPHA.email, subject: 'Hello', body: 'Marker.' });
        zoe.receive({ from: 'other@example.net', subject: `Re: ${ref}`, body: 'We received it.' });
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          replies: [{ ref, kind: 'received' }],
          unconfirmed: [{}, {}],
          stopped: 'mailbox-not-read',
        });
        // No later look tells of them.
        expect(await zoe.checkInbox()).toMatchObject({ new_replies: 0 });
      });

      it('[failure-contract] has the record from before again when upstream was killed with half of the new one saved, and all goes on from there', async (test) => {
        const { zoe, gateway, letters, problems } = await personWith(
          test,
          [ALPHA, BRAVO],
          killedWithHalfSaved,
        );
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        const before = zoe.savedState;
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          stopped: 'record-put-back',
        });
        expect(zoe.savedState).toBe(before);
        expect(readdirSync(dirname(zoe.home)).filter((name) => name.includes('.before'))).toEqual(
          [],
        );
        expect(problems()).toMatchObject([
          { message: 'Upstream job failed' },
          { fields: { problemCode: 'RECORD-01', reason: expect.any(String) as string } },
        ]);

        // Upstream itself takes the record, sends what still waits, and reads the same mail again.
        await zoe.call('fdb_send', { accept_warning: 'yes' });
        expect(zoe.delivered).toEqual([BRAVO.email]);
        expect(await zoe.checkInbox()).toMatchObject({ replies: [{ ref, kind: 'received' }] });
      });

      it('[record-size-warning] adds the whole id of each mail to the record, so a few odd ones add more than 1 MiB, and the app can tell', async (test) => {
        const { zoe, gateway, letters } = await personWith(test, [ALPHA]);
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        const sizes = new StateFileSizes({ open: () => Promise.resolve(zoe.home) });
        const logger = new RecordingLogger();
        const people = { listWithFolder: () => Promise.resolve([]) };
        const records = new LargeRecords({ people, sizes, timers: new FakeTimers(), logger });
        const look = async () => {
          const before = (await sizes.sizeOf(person)) ?? 0;
          const { read_replies: job } = records.around({
            read_replies: {
              run: async () => {
                expect((await gateway.readReplies(person, zoe.mailbox, HELD)).stopped).toBe(
                  undefined,
                );
                return { outcome: 'done' };
              },
            },
          });
          await job?.run({ personId: person, kind: 'read_replies' } as Job, HELD);
          return ((await sizes.sizeOf(person)) ?? 0) - before;
        };
        const mail = { from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' };
        zoe.receive({ ...mail, messageId: '<made-up-1@alpha.example.org>' });
        expect(await look()).toBeLessThan(2000);
        expect(logger.entries).toEqual([]);

        for (const letter of ['a', 'b', 'c']) {
          zoe.receive({ ...mail, messageId: `<${letter.repeat(400_000)}@alpha.example.org>` });
        }
        const added = await look();
        expect(added).toBeGreaterThan(1_200_000);
        expect(logger.entries).toMatchObject([
          { level: 'warn', fields: { problemCode: 'RECORD-03', addedBytes: added } },
        ]);
        // The record can still be read.
        expect((await gateway.readRecord(person)).mailRead).toHaveLength(4);
      });

      it('[state-contract] with each save, upstream first keeps the record that it replaces, and a mailbox check saves once', async (test) => {
        const { zoe, gateway, letters, send } = await personWith(test, [ALPHA, BRAVO], savesNoted);
        const saves = join(zoe.home, 'saves');
        /** How often this saves. Each time it is the same two files, in the same order. */
        const savesOf = async (work: () => Promise<unknown>): Promise<number> => {
          let replaced = createHash('sha256').update(zoe.savedState).digest('hex');
          await work();
          const steps = readFileSync(saves, 'utf8').trimEnd().split('\n');
          rmSync(saves);
          for (let at = 0; at < steps.length; at += 2) {
            expect(steps[at]).toBe(`state.bak ${replaced}`);
            expect(steps[at + 1]).toMatch(/^state\.json [0-9a-f]{64}$/);
            replaced = steps[at + 1]?.slice('state.json '.length) ?? '';
          }
          return steps.length / 2;
        };
        // Both begin with `fdb_status`, which saves once. A send saves after each letter, and at its end.
        // The app tries the first letter in a call of its own.
        expect(await savesOf(send)).toBe(1 + (1 + 1) + (1 + 1));
        expect(zoe.delivered).toHaveLength(2);
        const ref = letters[0]?.ref ?? '';
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        zoe.receive({ from: BRAVO.email, subject: 'Hello', body: 'Marker.' });
        const check = () => gateway.readReplies(person, zoe.mailbox, HELD);
        expect(await savesOf(check)).toBe(1 + 1);
        // Also when there is nothing to read.
        expect(await savesOf(check)).toBe(1 + 1);
      });

      it('[failure-contract] keeps the record when upstream was killed between the two files of a save', async (test) => {
        const { zoe, gateway, letters, problems } = await personWith(
          test,
          [ALPHA, BRAVO],
          killedBeforeReplacing,
        );
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        const before = zoe.savedState;
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          stopped: 'mailbox-not-read',
        });
        expect(zoe.savedState).toBe(before);
        expect(readFileSync(join(zoe.home, 'state.bak'), 'utf8')).toBe(before);
        expect(readdirSync(dirname(zoe.home)).filter((name) => name.includes('.before'))).toEqual(
          [],
        );
        expect(problems()).toMatchObject([{ message: 'Upstream job failed' }]);
        expect(await zoe.checkInbox()).toMatchObject({ replies: [{ ref, kind: 'received' }] });
      });

      it('[failure-contract] does not undo a letter that somebody else sends during a mailbox check, and sends it to nobody twice', async (test) => {
        const { zoe, gateway, letters, problems, send } = await personWith(
          test,
          [ALPHA, BRAVO],
          killedWithHalfSaved,
        );
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        let goOn = (): void => undefined;
        const isFree = new Promise<void>((resolve) => {
          goOn = resolve;
        });
        // The mail server has the letter, and its answer takes a while.
        const port = await relayed(test, zoe, (data, client) => {
          void (zoe.delivered.length === 0 ? Promise.resolve() : isFree).then(() =>
            client.write(data),
          );
        });
        zoe.settings = { FDB_SMTP_PORT: String(port) };
        const before = zoe.savedState;
        let byHand: Promise<unknown> | undefined;
        let asked = 0;
        const confirm = async (): Promise<boolean> => {
          asked += 1;
          if (asked < 2) return true;
          // The copy is there. Now somebody runs upstream by hand, which locks the folder until its end.
          byHand = zoe.call('fdb_send', { accept_warning: 'yes' });
          await vi.waitFor(() => {
            expect(zoe.delivered).toEqual([BRAVO.email]);
          }, 30_000);
          expect(zoe.savedState).toBe(before);
          // By then the check waits for the lock.
          setTimeout(goOn, 1500);
          return true;
        };
        const hold = { stop: NEVER_STOPS, confirm };
        expect(await gateway.readReplies(person, zoe.mailbox, hold)).toEqual({
          ...NOTHING_READ,
          stopped: 'mailbox-not-read',
        });
        expect(await byHand).toMatchObject({ sent: [expect.any(String)] });
        expect(zoe.savedState).not.toBe(before);
        const why = 'not used, because something else has saved the record since it was made';
        expect(problems()).toMatchObject([
          { message: 'Upstream job failed' },
          { fields: { reason: expect.stringContaining(why) as unknown } },
        ]);

        await expect(send()).rejects.toMatchObject({ problem: 'unreadable-record' });
        await expect(
          gateway.sendQueued(
            person,
            zoe.mailbox,
            { approved: [], acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
            HELD,
          ),
        ).rejects.toMatchObject({ problem: 'unreadable-record' });
        expect(zoe.delivered).toEqual([BRAVO.email]);
        // Whoever puts it right finds both: the record that knows of the letter, and the one that does not.
        const kept = readFileSync(join(zoe.home, 'state.bak'), 'utf8');
        const copy = readFileSync(`${zoe.home}.before-check`, 'utf8');
        expect([copy === before, kept === before]).toEqual([true, false]);
      });

      it('[mail-contract] reads the mailboxes that exist, and names those that do not', async (test) => {
        const { zoe, gateway, letters } = await personWith(test, [ALPHA]);
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        zoe.receive({ from: 'other@example.net', subject: `Re: ${ref}`, body: 'We received it.' });
        const { mailbox } = zoe;
        const settings = { ...mailbox.settings, mailboxes: ['INBOX', 'Archive'] };
        expect(await gateway.readReplies(person, { ...mailbox, settings }, HELD)).toMatchObject({
          replies: [{ ref, kind: 'received' }],
          unconfirmed: [{ ref }],
          foldersNotFound: ['Archive'],
        });
      });

      it('[isolation-rule-6] the password is in no log entry, no result and no file, whatever happens', async (test) => {
        const { zoe, gateway, letters, send, logger } = await personWith(test, [ALPHA, BRAVO]);
        const marker = 'marker-of-a-wrong-password';
        const wrong = { ...zoe.mailbox, password: new Secret(marker) };
        const right = zoe.mailbox.password.reveal();
        const results: unknown[] = [];
        results.push(await send(wrong), await gateway.readReplies(person, wrong, HELD));
        results.push(await send(), await gateway.readReplies(person, zoe.mailbox, HELD));
        expect(zoe.delivered).toHaveLength(letters.length);
        const files = readdirSync(zoe.home, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'));
        expect(files.length).toBeGreaterThan(1);
        for (const secret of [marker, right]) {
          expect(JSON.stringify(results)).not.toContain(secret);
          expect(logger.contains(secret)).toBe(false);
          expect(files.join('\n')).not.toContain(secret);
        }
      });
    },
  );
