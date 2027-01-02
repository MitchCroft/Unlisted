import {
  KeptBackReminders,
  SendApproved,
  asAuditEntryId,
  asReplyId,
  asRequestRef,
  letterName,
  whatToAct,
} from '@unlisted/core';
import type {
  AuditRepository,
  JobRepository,
  MeaningToSave,
  MeaningWord,
  NewAuditEntry,
  NewReply,
  Person,
  ReplyId,
  ReplyRepository,
  RequestRef,
  RequestRepository,
  SendResult,
  SendingRepository,
  WaitingLetter,
} from '@unlisted/core';
import { FakeClock, HELD, RecordingLogger, testHash } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { at, changes, storedOf } from '../requests/request-repository-contract.js';
import {
  CONSENT,
  LEFT_OUT,
  REMINDER,
  TO_SEND,
  VERSION,
  WAITING,
  ann,
  approvalOf,
  approvedEntry,
  ben,
  beginOf,
  jobOf,
  owner,
  send,
} from './sending-repository-contract.js';

/** What the suite needs from one implementation. All of it is the same database. */
export interface SayMeaningHarness {
  readonly sendings: SendingRepository;
  readonly requests: RequestRepository;
  readonly replies: ReplyRepository;
  readonly jobs: JobRepository;
  readonly audit: AuditRepository;
  /** Puts something in place of the checksum of what was said that is none. */
  damageMeaning(id: ReplyId): Promise<void>;
  close(): Promise<void>;
}

/** A letter to it is among those that an approval lets go. */
const ALPHA = REMINDER.ref;
const BRAVO = asRequestRef('req-0000000b');
const R1 = asReplyId('00000006-0000-4000-8000-000000000001');
const R2 = asReplyId('00000006-0000-4000-8000-000000000002');
const TEXT = 'Your request was handled by our team.';
const answer = (id: ReplyId, ref = ALPHA, kind = 'unclear', text = TEXT): NewReply => ({
  ...{ id, ref, kind, receivedAt: at(1), storedAt: at(1) },
  content: { sender: '', subject: '', text, isCut: false, hasAttachments: false },
});

let entries = 0;
const entry = (now: MeaningWord, ref: RequestRef = ALPHA, personId = ann): NewAuditEntry => ({
  id: asAuditEntryId(`00000007-0000-4000-8000-${String((entries += 1)).padStart(12, '0')}`),
  ...{ personId, accountId: owner, action: 'answer-meaning-said' },
  details: { request: ref, before: 'nobody-said', now },
});

const names = (letters: readonly WaitingLetter[]): readonly string[] => letters.map(letterName);

/**
 * Runs the job that sends, with everything but the database made up, and the removal tool and the mail server as
 * they would be. `whileLeavingOut` is what somebody does meanwhile.
 */
async function sendApproved(
  { jobs, requests, sendings }: SayMeaningHarness,
  whileLeavingOut: () => Promise<unknown> = () => Promise.resolve(),
) {
  const job = await jobs.claimNext({ mark: 'mark', startedAt: at(6), except: [] });
  if (job?.kind !== 'send_approved') throw new Error('No approval waits');
  const person = { profileVersion: VERSION, consent: CONSENT, workContacts: false };
  let waiting: readonly WaitingLetter[] = WAITING;
  const delivered: WaitingLetter[] = [];
  const logger = new RecordingLogger();
  const result = await new SendApproved({
    ...{ requests, sendings, logger, hash: testHash, clock: new FakeClock(at(6)) },
    people: { find: () => Promise.resolve(person as unknown as Person) },
    access: { authorise: () => Promise.resolve({ allowed: true, via: 'owner' }) },
    folderDetails: { versionIn: () => Promise.resolve(VERSION) },
    mailboxes: {
      open: (_personId, fingerprint) => Promise.resolve({ fingerprint, login: {} as SendLogin }),
    },
    remindersWait: { of: () => Promise.resolve(false) },
    keptBackReminders: new KeptBackReminders({ repository: requests, logger }),
    gateway: {
      readRecord: () =>
        Promise.resolve({ fingerprint: 'record-1', requests: [], mailRead: [], waiting }),
      setAside: async (_personId, shown) => {
        waiting = waiting.filter(({ ref }) => ref !== shown.ref);
        await whileLeavingOut();
      },
      sendQueued: (_personId, _login, { approved }): Promise<SendResult> => {
        delivered.push(...approved.filter(({ byHandOnly }) => !byHandOnly));
        const sent = delivered.map(({ ref, followUp }) => ({
          ref,
          ...(followUp === undefined ? {} : { followUp }),
        }));
        const none = { bounced: [], doubtfulBounces: [], refused: [], heldForConsent: 0 };
        return Promise.resolve({ ...none, sent, mayHaveGone: 'none' });
      },
    },
    daily: { letters: 50, timeZone: 'Etc/UTC' },
    ids: { newId: () => entry('deleted').id },
  }).run(job, HELD);
  await result.saveFirst?.();
  const end = { exitCode: undefined, finishedAt: at(7) };
  await jobs.finish(
    { id: job.id, mark: 'mark' },
    result.outcome === 'done'
      ? { ...end, state: 'done' }
      : { ...end, state: 'failed', failure: result.failure ?? 'other' },
  );
  return { delivered: names(delivered), outcome: result.outcome };
}
type SendLogin = Parameters<
  ConstructorParameters<typeof SendApproved>[0]['gateway']['sendQueued']
>[1];

/** The behaviour every `SendingRepository` must have when somebody says what an answer means. */
export function describeSayMeaningContract(
  name: string,
  create: () => Promise<SayMeaningHarness>,
): void {
  describe(`[contract-tests] [reply-classes] what an answer means: ${name}`, () => {
    let harness: SayMeaningHarness;
    const list = async () => (await storedOf(harness.requests, ann)).lettersVersion;
    const add = async (...its: readonly NewReply[]) => {
      const mails = its.map((reply) => ({ mailId: `<${reply.id}@example.org>`, reply }));
      await harness.replies.add(ann, mails);
    };
    beforeEach(async () => {
      harness = await create();
      await harness.requests.save(ann, '', changes({ waiting: WAITING }));
      await add(answer(R1));
    });
    afterEach(() => harness.close());

    const saidOf = async (id = R1) => (await harness.replies.find(ann, id))?.said;
    const press = async (
      meaning: MeaningWord,
      more: Partial<MeaningToSave> & { readonly text?: string } = {},
    ): Promise<MeaningToSave> => {
      const { text = TEXT, ...rest } = more;
      const said = await saidOf(more.replyId);
      const before = typeof said === 'object' ? said.meaning : undefined;
      return {
        ...{ replyId: R1, ref: ALPHA, meaning, by: owner, at: at(5) },
        seen: { meaning: before, text, listVersion: await list() },
        ...rest,
      };
    };
    const say = async (...given: Parameters<typeof press>) =>
      harness.sendings.sayMeaning(ann, await press(...given), entry(given[0]));
    const keptBack = async () => {
      const { requests } = await harness.requests.listKeptBack(ann);
      return [...requests].map(([ref, { reason }]) => `${ref} ${reason}`);
    };
    const entriesOf = async () =>
      (await harness.audit.list(ann)).entries
        .filter(({ action }) => action === 'answer-meaning-said')
        .map(({ details }) => details['now']);
    const acts = async () =>
      (await harness.jobs.listNewest(ann, 10))
        .filter(({ kind }) => kind === 'act')
        .map((job) => [job.state, job.arguments.action]);
    const approve = async (number: number, letters: readonly WaitingLetter[] = TO_SEND) => {
      const approval = approvalOf(number, await list());
      const its = approval.letters.map((each) =>
        each.part !== 'send' || letters.some(({ ref }) => ref === each.ref)
          ? each
          : { ...each, part: 'set-aside' as const },
      );
      const wanted = approvalOf(number, await list(), { letters: its });
      return harness.sendings.approve(wanted, jobOf(number), approvedEntry());
    };
    const startJob = () => harness.jobs.claimNext({ mark: 'mark', startedAt: at(6), except: [] });

    it('is kept beside the answer with who and when, and counts as reading it', async () => {
      const before = await list();
      expect(await say('deleted')).toBe('said');
      const said = { meaning: 'deleted', by: owner, at: at(5) };
      const found = await harness.replies.find(ann, R1);
      expect(found).toMatchObject({ said, readAt: at(5), kind: 'unclear' });
      expect((await harness.replies.list(ann)).replies).toMatchObject([{ id: R1, said }]);
      const { answers } = await harness.requests.listKeptBack(ann);
      expect(answers).toEqual(new Map([[ALPHA, { id: R1, isClear: false, said }]]));
      expect(await entriesOf()).toEqual(['deleted']);
      // A page that is open shows the letters of before.
      expect(await list()).not.toBe(before);
    });

    it('keeps the time at which somebody read it before', async () => {
      await harness.replies.markRead(ann, R1, at(2));
      await say('deleted');
      expect((await harness.replies.find(ann, R1))?.readAt).toEqual(at(2));
    });

    it('keeps reminders back for this request alone, whatever the words of others are', async () => {
      await add(answer(R2, BRAVO));
      await say('refused');
      expect(await keptBack()).toEqual([`${ALPHA} said`]);
      expect(await saidOf(R2)).toBeUndefined();
      await say('details');
      expect(await keptBack()).toEqual([]);
      await say('nothing');
      expect(await keptBack()).toEqual([`${ALPHA} said`]);
      await say('not-sure');
      expect(await keptBack()).toEqual([]);
      expect(await saidOf()).toMatchObject({ meaning: 'not-sure' });
    });

    it('changes nothing when the same is said again, and nobody else has said it then', async () => {
      await say('deleted');
      const version = await list();
      expect(await say('deleted', { at: at(7) })).toBe('same');
      expect(await saidOf()).toMatchObject({ at: at(5) });
      expect(await entriesOf()).toEqual(['deleted']);
      expect(await list()).toBe(version);
    });

    it('does not count for what was not on the screen', async () => {
      const seen = { meaning: undefined, text: TEXT, listVersion: await list() };
      const other = { ...seen, text: 'Other words.' };
      expect(await say('deleted', { seen: other })).toBe('look-again');
      expect(await say('deleted', { seen: { ...seen, text: undefined } })).toBe('look-again');
      expect(await say('deleted', { seen: { ...seen, listVersion: 'old' } })).toBe('look-again');
      expect(await say('deleted', { replyId: R2 })).toBe('no-such-reply');
      expect(await say('deleted', { ref: BRAVO })).toBe('no-such-reply');

      // Somebody else was faster, on another page.
      await say('refused');
      const listVersion = await list();
      expect(await say('deleted', { seen: { ...seen, listVersion } })).toBe('look-again');
      expect(await saidOf()).toMatchObject({ meaning: 'refused' });
      expect(await entriesOf()).toEqual(['refused']);
      expect(await acts()).toEqual([]);
    });

    it('[isolation-rule-1] does not count for the answer of another person', async () => {
      const wanted = await press('deleted');
      const ofBen = await harness.requests.load(ben);
      const seen = { ...wanted.seen, listVersion: ofBen?.lettersVersion ?? '' };
      const given = { ...wanted, seen };
      const result = await harness.sendings.sayMeaning(ben, given, entry('deleted', ALPHA, ben));
      expect(result).toBe('no-such-reply');
      expect(await harness.sendings.isStillSaid(ben, R1, 'deleted')).toBe(false);
      expect(await saidOf()).toBeUndefined();
    });

    it('is over with a newer answer that is clear, and stays beside the old one', async () => {
      await say('deleted');
      await add(answer(R2, ALPHA, 'received'));
      expect(await keptBack()).toEqual([`${ALPHA} said`]);
      const R3 = asReplyId('00000006-0000-4000-8000-000000000003');
      const wanted = await press('refused');
      await add(answer(R3, ALPHA, 'done'));
      expect(await keptBack()).toEqual([]);
      expect(await saidOf()).toMatchObject({ meaning: 'deleted' });
      // It came while the page was open.
      expect(await harness.sendings.sayMeaning(ann, wanted, entry('refused'))).toBe('newer-answer');
      expect(await say('deleted', { replyId: R3 })).toBe('is-clear');
    });

    it('asks again about another unclear answer, and reminders stay back until then', async () => {
      await say('deleted');
      await add(answer(R2));
      expect(await keptBack()).toEqual([`${ALPHA} said`]);
      expect(await say('refused')).toBe('newer-answer');
      expect(await harness.sendings.isStillSaid(ann, R1, 'deleted')).toBe(false);
      expect(await say('details', { replyId: R2 })).toBe('said');
      expect(await keptBack()).toEqual([]);
      expect(await harness.sendings.isStillSaid(ann, R2, 'details')).toBe(true);
      expect(await harness.sendings.isStillSaid(ann, R2, 'deleted')).toBe(false);
    });

    it('comes with a job in the same step, or with none of both', async () => {
      const about = { action: 'decline-details' as const, letters: [ALPHA], reply: R1 };
      expect(await say('details', { act: { about, job: jobOf(1) } })).toBe('said');
      expect(await acts()).toEqual([['queued', 'decline-details']]);
      // A job with this id is there, so nothing of it is saved.
      const again = await press('deleted', { act: { about, job: jobOf(1) } });
      await expect(harness.sendings.sayMeaning(ann, again, entry('deleted'))).rejects.toThrow();
      expect(await saidOf()).toMatchObject({ meaning: 'details' });
      expect(await entriesOf()).toEqual(['details']);
      // The removal tool may be writing at this moment.
      await startJob();
      expect(await say('deleted')).toBe('still-telling');
      expect(await saidOf()).toMatchObject({ meaning: 'details' });
    });

    it('does not count as setting the reminder aside', async () => {
      const shown = [{ ref: ALPHA, followUp: 'reminder', fingerprint: 'a'.repeat(64) }];
      const act = { about: whatToAct('set-aside', shown), job: jobOf(1) };
      expect(await say('deleted', { act })).toBe('said');
      await say('details');
      expect(await keptBack()).toEqual([]);
    });

    it('is not taken away when somebody undoes that the reminder was set aside, nor the other way round', async () => {
      const shown = [{ ref: ALPHA, followUp: 'reminder', fingerprint: 'a'.repeat(64) }];
      await harness.sendings.act(ann, whatToAct('set-aside', shown), jobOf(1));
      const undone = (): NewAuditEntry => ({
        ...entry('deleted'),
        action: 'reminder-wanted-again',
        details: { request: ALPHA },
      });
      await say('deleted');
      expect(await keptBack()).toEqual([`${ALPHA} left-out`]);
      await say('not-sure');
      expect(await keptBack()).toEqual([`${ALPHA} left-out`]);
      await say('refused');
      const at9 = { entry: undone(), at: at(9) };
      expect(await harness.requests.letReminderGo(ann, ALPHA, [BRAVO], at9)).toBe(true);
      expect(await keptBack()).toEqual([`${ALPHA} said`]);
      const again = { entry: undone(), at: at(9) };
      expect(await harness.requests.letReminderGo(ann, ALPHA, [BRAVO], again)).toBe(false);
      expect(await keptBack()).toEqual([`${ALPHA} said`]);
    });

    it('keeps the reminder back when it is damaged, until somebody says it again or undoes it', async () => {
      await say('deleted');
      await harness.damageMeaning(R1);
      expect(await saidOf()).toBe('damaged');
      expect(await keptBack()).toEqual([`${ALPHA} unclear`]);
      expect(await say('details')).toBe('said');
      expect(await keptBack()).toEqual([]);

      await harness.damageMeaning(R1);
      const undone = {
        entry: {
          ...entry('deleted'),
          action: 'reminder-wanted-again' as const,
          details: { request: ALPHA },
        },
        at: at(9),
      };
      expect(await harness.requests.letReminderGo(ann, ALPHA, [BRAVO], undone)).toBe(true);
      expect((await harness.requests.listKeptBack(ann)).damaged).toEqual([]);
      expect(await saidOf()).toBeUndefined();
      expect((await keptBack()).filter((each) => each.startsWith(ALPHA))).toEqual([]);
    });

    describe('[review-approve] and letters that somebody approved before', () => {
      it('go not at all when one of them is to this company, also if the job begins right after', async () => {
        expect(await approve(1)).toMatchObject({ result: 'approved' });
        const begin = await beginOf(harness.sendings, 1, { jobId: jobOf(1).id });
        expect(await say('deleted')).toBe('said');
        expect((await harness.sendings.find(ann, send(1)))?.ended).toEqual({
          ...{ at: at(5), stopped: 'answer-said', mayHaveGone: 'none' },
        });
        await startJob();
        expect(await harness.sendings.begin(ann, send(1), begin)).toBe(false);
        expect(await harness.sendings.listInDoubt(ann)).toEqual([]);
      });

      it('go when none of them is to this company, whatever somebody says about it', async () => {
        const about = { replyId: R2, ref: BRAVO };
        await add(answer(R2, BRAVO));
        await approve(1);
        const version = await list();
        const job = { ...jobOf(2), createdAt: at(8) };
        const act = {
          about: { action: 'decline-details', letters: [BRAVO], reply: R2 },
          job,
        } as const;
        for (const meaning of ['deleted', 'refused', 'nothing', 'not-sure'] as const) {
          expect(await say(meaning, about)).toBe('said');
        }
        expect(await say('details', { ...about, act })).toBe('said');
        // So it can still be approved with a page from before, too.
        expect(await list()).toBe(version);
        expect(await sendApproved(harness)).toEqual({
          delivered: names(TO_SEND),
          outcome: 'done',
        });
        const { ended, letters } = (await harness.sendings.find(ann, send(1))) ?? {};
        expect(ended).not.toHaveProperty('stopped');
        expect(letters?.filter(({ state }) => state === 'went')).toHaveLength(3);
      });

      it('go not at all when one to this company was left out, because the choice can need that one', async () => {
        await approve(
          1,
          TO_SEND.filter((each) => each !== REMINDER),
        );
        expect(await say('details')).toBe('said');
        expect((await harness.sendings.find(ann, send(1)))?.ended).toMatchObject({
          stopped: 'answer-said',
        });
        expect(await sendApproved(harness)).toEqual({ delivered: [], outcome: 'failed' });
      });

      it('go not at all when a reminder waits that they did not see, and that somebody lets go now', async () => {
        const waiting = WAITING.filter((each) => each !== REMINDER);
        await say('deleted');
        const letters = approvalOf(1, '').letters.filter(({ ref }) => ref !== ALPHA);
        expect(waiting).toHaveLength(letters.length);
        const approval = approvalOf(1, await list(), { letters });
        await harness.sendings.approve(approval, jobOf(1), approvedEntry());
        expect(await say('not-sure')).toBe('said');
        expect((await harness.sendings.find(ann, send(1)))?.ended).toMatchObject({
          stopped: 'answer-said',
        });
        expect(await sendApproved(harness)).toEqual({ delivered: [], outcome: 'failed' });
      });

      it('are not stopped while their job leaves letters out, and what it left out is written down', async () => {
        await approve(1);
        const said: string[] = [];
        const sent = await sendApproved(harness, async () => said.push(await say('deleted')));
        expect([said, sent.outcome]).toEqual([['on-their-way'], 'done']);
        expect(sent.delivered).toEqual(names(TO_SEND));
        expect(await saidOf()).toBeUndefined();
        const { letters } = (await harness.sendings.find(ann, send(1))) ?? {};
        expect(letters?.find(({ ref }) => ref === LEFT_OUT.ref)?.state).toBe('set-aside');
        const { entries: trail } = await harness.audit.list(ann);
        expect(trail.filter(({ action }) => action === 'letter-skipped')).toMatchObject([
          { details: { request: LEFT_OUT.ref } },
        ]);
        // Once it is over, the choice counts.
        expect(await say('deleted')).toBe('said');
      });

      it('[failure-contract] do not keep anybody from saying it once their job has died', async () => {
        await approve(1);
        await startJob();
        expect(await say('deleted')).toBe('on-their-way');
        const [running] = await harness.jobs.listRunning();
        if (running === undefined) throw new Error('No job runs');
        expect(await harness.jobs.failAbandoned(running, at(9), 'cut-off')).toBe(true);
        expect(await say('deleted')).toBe('said');
        expect(await keptBack()).toEqual([`${ALPHA} said`]);
      });

      it('are not stopped once they began, and nothing is saved', async () => {
        await approve(1);
        await startJob();
        const begin = await beginOf(harness.sendings, 1, { jobId: jobOf(1).id });
        expect(await harness.sendings.begin(ann, send(1), begin)).toBe(true);
        expect(await say('deleted')).toBe('on-their-way');
        expect(await saidOf()).toBeUndefined();
        expect(await entriesOf()).toEqual([]);
      });

      it('cannot be approved with the list from before', async () => {
        const version = await list();
        await say('details');
        const late = approvalOf(1, version);
        expect(await harness.sendings.approve(late, jobOf(1), approvedEntry())).toMatchObject({
          result: 'look-again',
        });
      });
    });
  });
}
