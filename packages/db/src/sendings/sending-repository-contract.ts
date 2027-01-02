import {
  FIRST_ANSWERS,
  LAST_ANSWERS,
  NOTHING_KEPT_BACK,
  UnreadableSendingError,
  approvalFingerprint,
  asAccountId,
  asAuditEntryId,
  asJobId,
  asPersonId,
  asSendId,
  consentFingerprint,
  countedAsSent,
  fingerprintOf,
  idOf,
  JobArgumentError,
  letterName,
  mayBeSent,
  whatToAct,
} from '@unlisted/core';
import type {
  AccountId,
  Answer,
  AnswerToList,
  Approval,
  AuditRepository,
  Consent,
  FirstAnswers,
  FirstSaid,
  LastAnswers,
  JobEnd,
  JobId,
  JobRepository,
  JobToQueue,
  LetterId,
  LetterPart,
  LetterState,
  NewAuditEntry,
  PastedAnswerRepository,
  PersonId,
  SaidOnPage,
  RequestRepository,
  Said,
  SendingBegin,
  SendingEnd,
  SendingNow,
  SendingRepository,
  SendingYes,
  SendId,
  StoredSending,
  WaitingLetter,
} from '@unlisted/core';
import { testHash } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { at, changes, letter, storedOf, went } from '../requests/request-repository-contract.js';

/** What the suite needs from one implementation. */
export interface SendingRepositoryHarness {
  readonly sendings: SendingRepository;
  readonly requests: RequestRepository;
  readonly jobs: JobRepository;
  readonly audit: AuditRepository;
  readonly pastedAnswers: PastedAnswerRepository;
  /** Gives the person this `profileVersion`, as a change of the details does. */
  setProfileVersion(personId: PersonId, version: number): Promise<void>;
  removePerson(personId: PersonId): Promise<void>;
  /** Puts a word that is no state where the state of the first letter of this send is. */
  damage(sendId: SendId): Promise<void>;
  close(): Promise<void>;
}

const uuid = (kind: number, number: number): string =>
  `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(number).padStart(12, '0')}`;

export const owner = asAccountId(uuid(1, 1));
export const ann = asPersonId(uuid(2, 1));
export const ben = asPersonId(uuid(2, 2));
/** A harness with real foreign keys creates these first. Each has `VERSION` as `profileVersion`. */
export const SENDING_PEOPLE: readonly (readonly [PersonId, AccountId])[] = [
  [ann, owner],
  [ben, owner],
];
export const VERSION = 3;

export const send = (number: number): SendId => asSendId(uuid(3, number));
export const jobOf = (number: number): JobToQueue => ({
  id: asJobId(uuid(4, number)),
  requestedBy: owner,
  createdAt: at(number),
});

export const FIRST = letter('req-00000001', { to: 'one@broker.example.org' });
export const SECOND = letter('req-00000002', { to: 'two@broker.example.org' });
export const REMINDER = letter('req-00000003', {
  followUp: 'reminder',
  kind: 'reminder',
  text: 'You have not answered.',
});
const BY_HAND = letter('req-00000004', { byHandOnly: true });
export const LEFT_OUT = letter('req-00000005');
export const WAITING = [FIRST, SECOND, REMINDER, BY_HAND, LEFT_OUT];
export const TO_SEND = [FIRST, SECOND, REMINDER];

const partOf = (each: WaitingLetter): LetterPart =>
  each.byHandOnly ? 'by-hand' : each === LEFT_OUT ? 'set-aside' : 'send';

export function approvalOf(
  number: number,
  listVersion: string,
  more: Partial<Omit<Approval, 'fingerprint'>> = {},
): Approval {
  const approval = {
    id: send(number),
    personId: ann,
    letters: WAITING.map((each) => ({
      ref: each.ref,
      ...(each.followUp === undefined ? {} : { followUp: each.followUp }),
      kind: each.kind,
      brokerName: each.brokerName,
      part: partOf(each),
      fingerprint: fingerprintOf(each, testHash),
    })),
    listVersion,
    profileVersion: VERSION,
    consent: consentFingerprint(CONSENT, testHash),
    mailbox: testHash.sha256('mailbox'),
    sendAllTheSame: false,
    approvedBy: owner,
    approvedAt: at(number),
    ...more,
  };
  return { ...approval, fingerprint: approvalFingerprint(approval, testHash) };
}

let entries = 0;
export const approvedEntry = (personId = ann): NewAuditEntry => ({
  id: asAuditEntryId(uuid(5, (entries += 1))),
  personId,
  accountId: owner,
  action: 'batch-approved',
  details: { letters: TO_SEND.length },
});
export const answeredEntry = (said: Said): NewAuditEntry => ({
  id: asAuditEntryId(uuid(5, (entries += 1))),
  personId: ann,
  accountId: owner,
  action: 'letters-in-doubt-answered',
  details: { said, letters: 1 },
});
const skippedEntry = (): NewAuditEntry => ({
  id: asAuditEntryId(uuid(5, (entries += 1))),
  personId: ann,
  accountId: owner,
  action: 'letter-skipped',
  details: { request: LEFT_OUT.ref },
});

export const CONSENT: Consent = {
  ...{ givenBy: owner, givenAt: at(0), givenFor: 'self', wording: 'I agree' },
  profileVersion: VERSION,
};

/** The yes for an approval, with these letters waiting. Whether it began before is not looked at here. */
export function yesFor(
  approval: Approval,
  waiting: readonly WaitingLetter[] = WAITING.filter((each) => each !== LEFT_OUT),
  stage: SendingNow['stage'] = 'set-aside',
): SendingYes {
  const sending: StoredSending = {
    ...approval,
    letters: approval.letters.map((each) => ({ ...each, state: 'waits' })),
    ...{ jobId: jobOf(1).id, beganAt: undefined, tries: 0, isOneMore: false, ended: undefined },
  };
  const now: SendingNow = {
    ...{ stage, waiting, inDoubt: [], access: { allowed: true, via: 'owner' } },
    person: { profileVersion: VERSION, consent: CONSENT },
    ...{
      remindersWait: false,
      keptBack: NOTHING_KEPT_BACK,
      folderVersion: VERSION,
      mailbox: approval.mailbox,
      listVersion: approval.listVersion,
    },
  };
  const answer = mayBeSent(sending, now, testHash);
  if (!answer.ok) throw new Error(`It may not be sent: ${answer.reason}`);
  return answer.yes;
}

/** What the job of this send of Ann's gives, for the approval as it is stored. */
export async function beginOf(
  sendings: SendingRepository,
  number: number,
  more: Partial<SendingBegin> = {},
): Promise<SendingBegin> {
  const stored = await sendings.find(ann, send(number));
  if (stored === undefined) throw new Error('There is no such send');
  return {
    ...{ jobId: jobOf(number).id, at: at(number + 1), tries: 3, isOneMore: false },
    yes: more.yes ?? yesFor(stored),
    ...more,
  };
}

export const endedWith = (
  outcomes: readonly (readonly [WaitingLetter, LetterState])[],
  more: Partial<SendingEnd> = {},
): SendingEnd => ({
  at: at(20),
  mayHaveGone: 'none',
  tries: 2,
  isOneMore: false,
  outcomes: outcomes.map(([each, state]) => ({
    ref: each.ref,
    ...(each.followUp === undefined ? {} : { followUp: each.followUp }),
    state,
  })),
  ...more,
});

export const says = (
  said: Said,
  letters: readonly WaitingLetter[],
  number = 1,
  minute = 30,
): Answer => ({
  sendId: send(number),
  letters: letters.map(({ ref: name, followUp }) => ({
    ref: name,
    ...(followUp === undefined ? {} : { followUp }),
  })),
  said,
  at: at(minute),
});

/** The state of each letter, by its reference. */
const statesOf = (sending: StoredSending | undefined): Record<string, string> =>
  Object.fromEntries((sending?.letters ?? []).map((each) => [each.ref, each.state]));

export function describeSendingRepositoryContract(
  name: string,
  create: () => Promise<SendingRepositoryHarness>,
): void {
  describe(`${name} as a SendingRepository`, () => {
    let harness: SendingRepositoryHarness;
    beforeEach(async () => {
      harness = await create();
      for (const person of [ann, ben]) {
        await harness.requests.save(person, '', changes({ waiting: WAITING }));
      }
    });
    afterEach(async () => {
      await harness.close();
    });

    const listVersion = async (person = ann): Promise<string> =>
      (await storedOf(harness.requests, person)).lettersVersion;

    /** Ann's letters are approved, for the list as it is now. */
    const approve = async (number: number, more: Partial<Omit<Approval, 'fingerprint'>> = {}) =>
      harness.sendings.approve(
        approvalOf(number, await listVersion(), more),
        jobOf(number),
        approvedEntry(),
      );

    const run = async (number: number): Promise<void> => {
      const claim = { mark: `mark-${String(number)}`, startedAt: at(number), except: [] };
      expect((await harness.jobs.claimNext(claim))?.id).toBe(jobOf(number).id);
    };
    const finish = async (number: number, state: 'done' | 'failed' = 'failed'): Promise<void> => {
      const start = { id: jobOf(number).id, mark: `mark-${String(number)}` };
      const [exitCode, finishedAt] = [undefined, at(number)];
      const end: JobEnd =
        state === 'done'
          ? { state, exitCode, finishedAt }
          : { state, failure: 'cut-off', exitCode, finishedAt };
      expect(await harness.jobs.finish(start, end)).toBe(true);
    };

    /** The job of send 1 has begun, and the app was killed. */
    const cutOffSend = async (): Promise<void> => {
      expect(await approve(1)).toEqual({ result: 'approved' });
      await run(1);
      expect(await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1))).toBe(
        true,
      );
      await finish(1);
    };

    const auditActions = async (): Promise<string[]> =>
      (await harness.audit.list(ann)).entries.map(({ action }) => action).sort();

    describe('[review-approve] an approval', () => {
      it('is stored with all that it says, a job that names it, and an entry', async () => {
        const approval = approvalOf(1, await listVersion(), { sendAllTheSame: true });
        const { id: jobId } = jobOf(1);
        expect(await harness.sendings.approve(approval, jobOf(1), approvedEntry())).toEqual({
          result: 'approved',
        });

        const stored = {
          ...approval,
          letters: approval.letters.map((each) => ({ ...each, state: 'waits' })),
          jobId,
          beganAt: undefined,
          tries: 0,
          isOneMore: false,
          ended: undefined,
        };
        expect(await harness.sendings.find(ann, send(1))).toEqual(stored);
        expect(await harness.sendings.findLast(ann)).toEqual(stored);
        expect(await harness.sendings.findByJob(ann, jobId)).toEqual(stored);
        expect(await harness.jobs.find(ann, jobId)).toMatchObject({
          kind: 'send_approved',
          state: 'queued',
          requestedBy: owner,
          arguments: { approved: approval.fingerprint },
        });
        expect(await auditActions()).toEqual(['batch-approved']);
        // A page that is open still shows what waits.
        expect(await listVersion()).toBe(approval.listVersion);
      });

      it('counts once: a second press names the first, also at the same moment', async () => {
        const version = await listVersion();
        const results = await Promise.all(
          [1, 2, 3].map((number) =>
            harness.sendings.approve(approvalOf(number, version), jobOf(number), approvedEntry()),
          ),
        );
        const approved = results.findIndex(({ result }) => result === 'approved') + 1;
        expect(approved).toBeGreaterThan(0);
        expect(results.filter(({ result }) => result === 'approved')).toHaveLength(1);
        const others = results.filter(({ result }) => result !== 'approved');
        expect(others).toEqual(
          [1, 2].map(() => ({ result: 'on-their-way', sendId: send(approved) })),
        );
        for (const number of [1, 2, 3].filter((each) => each !== approved)) {
          expect(await harness.sendings.find(ann, send(number))).toBeUndefined();
          expect(await harness.jobs.find(ann, jobOf(number).id)).toBeUndefined();
        }
        expect(await auditActions()).toEqual(['batch-approved']);

        await run(approved);
        const again = approvalOf(7, version);
        expect(await harness.sendings.approve(again, jobOf(7), approvedEntry())).toEqual({
          result: 'on-their-way',
          sendId: send(approved),
        });
      });

      it('does not count for another list or other details, and nothing is saved then', async () => {
        const version = await listVersion();
        await harness.requests.save(
          ann,
          (await storedOf(harness.requests, ann)).version,
          changes({ waiting: [...WAITING, letter('req-00000009')] }),
        );
        const old = approvalOf(1, version);
        const lookAgain = { result: 'look-again' };
        expect(await harness.sendings.approve(old, jobOf(1), approvedEntry())).toEqual(lookAgain);
        expect(await approve(1, { listVersion: '' })).toEqual(lookAgain);

        const now = approvalOf(1, await listVersion());
        await harness.setProfileVersion(ann, VERSION + 1);
        expect(await harness.sendings.approve(now, jobOf(1), approvedEntry())).toEqual(lookAgain);

        expect(await harness.sendings.findLast(ann)).toBeUndefined();
        expect(await harness.jobs.find(ann, jobOf(1).id)).toBeUndefined();
        expect(await auditActions()).toEqual([]);
      });

      it('cannot stand for a list that was never stored', async () => {
        await harness.removePerson(ben);
        const missing = approvalOf(1, 'any', { personId: ben });
        expect(await harness.sendings.approve(missing, jobOf(1), approvedEntry(ben))).toEqual({
          result: 'no-such-person',
        });
      });

      it('that no job took up any more makes way for the next one', async () => {
        await approve(1);
        await run(1);
        await finish(1);
        expect(await approve(2)).toEqual({ result: 'approved' });
        expect(await harness.sendings.find(ann, send(1))).toMatchObject({
          beganAt: undefined,
          ended: { at: at(2), stopped: 'cut-off', mayHaveGone: 'none' },
        });
        expect(await harness.sendings.listInDoubt(ann)).toEqual([]);
        expect((await harness.sendings.findLast(ann))?.id).toBe(send(2));
      });

      it('is not saved when its entry or its job cannot be', async () => {
        const entry = { ...approvedEntry(), details: { letters: -1 } } as NewAuditEntry;
        const approval = approvalOf(1, await listVersion());
        await expect(harness.sendings.approve(approval, jobOf(1), entry)).rejects.toThrow();
        expect(await harness.sendings.findLast(ann)).toBeUndefined();
        expect(await harness.jobs.find(ann, jobOf(1).id)).toBeUndefined();
        expect(await approve(1)).toEqual({ result: 'approved' });
      });

      it('[isolation-rule-1] is found only under its own person', async () => {
        await approve(1);
        expect(await harness.sendings.find(ben, send(1))).toBeUndefined();
        expect(await harness.sendings.findLast(ben)).toBeUndefined();
        expect(await harness.sendings.findByJob(ben, jobOf(1).id)).toBeUndefined();
        await run(1);
        expect(await harness.sendings.begin(ben, send(1), await beginOf(harness.sendings, 1))).toBe(
          false,
        );
        expect(await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1))).toBe(
          true,
        );
        const end = endedWith([[FIRST, 'went']]);
        expect(await harness.sendings.end(ben, send(1), end, [])).toBe(false);
        await finish(1);
        expect(await harness.sendings.listInDoubt(ben)).toEqual([]);
        expect(await harness.sendings.listTries(ben, at(0))).toEqual([]);
        const entry = answeredEntry('went');
        expect(await harness.sendings.answer(ben, says('went', [FIRST]), jobOf(2), entry)).toBe(
          'look-again',
        );
        const settled = [{ sendId: send(1), ref: FIRST.ref, state: 'went' as const }];
        expect(await harness.sendings.settle(ben, settled)).toBe(false);
        expect(await harness.sendings.listInDoubt(ann)).toHaveLength(3);
      });
    });

    describe('[review-approve] the begin of a send', () => {
      it('leaves every letter that is to go open, with what it says, before the first one goes', async () => {
        await approve(1);
        await run(1);
        expect(await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1))).toBe(
          true,
        );
        const stored = await harness.sendings.findLast(ann);
        expect(stored).toMatchObject({ beganAt: at(2), tries: 3, ended: undefined });
        expect(statesOf(stored)).toEqual({
          [FIRST.ref]: 'open',
          [SECOND.ref]: 'open',
          [REMINDER.ref]: 'open',
          [BY_HAND.ref]: 'waits',
          [LEFT_OUT.ref]: 'waits',
        });
        expect(await harness.sendings.listInDoubt(ann)).toEqual(
          TO_SEND.map((each) => ({
            sendId: send(1),
            jobId: jobOf(1).id,
            ref: each.ref,
            ...(each.followUp === undefined ? {} : { followUp: each.followUp }),
            kind: each.kind,
            brokerName: each.brokerName,
            fingerprint: fingerprintOf(each, testHash),
            state: 'open',
            isWithFirst: false,
            letter: { to: each.to, subject: each.subject, text: each.text },
          })),
        );
      });

      it('tells which answers go with the first letter to the same company', async () => {
        const answer = { ...REMINDER, ref: FIRST.ref };
        const letters = [FIRST, answer, SECOND, { ...REMINDER, ref: BY_HAND.ref }];
        const parts = ['send', 'send', 'by-hand', 'send'] as const;
        const approved = letters.map(({ ref, followUp, kind, brokerName }, index) => ({
          ...{ ref, kind, brokerName, part: parts[index] ?? 'send' },
          fingerprint: fingerprintOf(letters[index] ?? FIRST, testHash),
          ...(followUp === undefined ? {} : { followUp }),
        }));
        await approve(1, { letters: approved });
        await run(1);
        const yes = yesFor(approvalOf(1, await listVersion(), { letters: approved }), letters);
        const begin = await beginOf(harness.sendings, 1, { yes });
        expect(await harness.sendings.begin(ann, send(1), begin)).toBe(true);
        const inDoubt = await harness.sendings.listInDoubt(ann);
        expect(inDoubt.map(({ isWithFirst }) => isWithFirst)).toEqual([false, true, false]);
      });

      it('is possible once, for its own job, while that runs, and for exactly its letters', async () => {
        await approve(1);
        const begin = async (more: Partial<SendingBegin> = {}): Promise<boolean> =>
          harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1, more));
        expect(await begin()).toBe(false);
        await run(1);
        expect(await begin({ jobId: jobOf(2).id })).toBe(false);
        const version = await listVersion();
        const others = {
          'of another approval': yesFor(approvalOf(2, version)),
          'of one with the same id for something else': yesFor(
            approvalOf(1, version, { mailbox: 'm' }),
          ),
          'while a letter waits that was set aside': yesFor(
            approvalOf(1, version),
            WAITING,
            'start',
          ),
        };
        for (const [name, yes] of Object.entries(others)) {
          expect([name, await begin({ yes })]).toEqual([name, false]);
        }
        expect(await harness.sendings.listInDoubt(ann)).toEqual([]);

        const both = await Promise.all([begin(), begin()]);
        expect(both.filter(Boolean)).toHaveLength(1);
        expect(await begin()).toBe(false);
      });

      it('is not possible for a send that is over', async () => {
        await approve(1);
        await run(1);
        const end = endedWith([], { stopped: 'letters-differ', tries: 0 });
        expect(await harness.sendings.end(ann, send(1), end, [])).toBe(true);
        expect(await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1))).toBe(
          false,
        );
      });
    });

    describe('[sent-log] the end of a send', () => {
      it('saves what came of each letter, and keeps those that went, in one step', async () => {
        await approve(1);
        await run(1);
        await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1));
        const version = await listVersion();
        const end = endedWith(
          [
            [FIRST, 'went'],
            [SECOND, 'doubtful'],
            [REMINDER, 'went'],
            [LEFT_OUT, 'set-aside'],
          ],
          { stopped: 'server-unreachable', stoppedAt: { ref: REMINDER.ref, followUp: 'reminder' } },
        );
        expect(await harness.sendings.end(ann, send(1), end, [skippedEntry()])).toBe(true);

        const stored = await harness.sendings.findLast(ann);
        const { isOneMore, outcomes: _, tries, ...ended } = end;
        expect(stored).toMatchObject({ tries, isOneMore, ended });
        expect(statesOf(stored)).toEqual({
          [FIRST.ref]: 'went',
          [SECOND.ref]: 'doubtful',
          [REMINDER.ref]: 'went',
          [BY_HAND.ref]: 'waits',
          [LEFT_OUT.ref]: 'set-aside',
        });
        const { byHandOnly: _one, ...first } = FIRST;
        const { byHandOnly: _two, ...reminder } = REMINDER;
        expect((await storedOf(harness.requests, ann)).sent).toEqual([
          { ...first, sentAt: at(20) },
          { ...reminder, sentAt: at(20) },
        ]);
        expect(await harness.sendings.listInDoubt(ann)).toEqual([]);
        expect(await auditActions()).toEqual(['batch-approved', 'letter-skipped']);
        expect(await listVersion()).not.toBe(version);
      });

      it('changes nothing when it comes again', async () => {
        await approve(1);
        await run(1);
        await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1));
        const end = endedWith([
          [FIRST, 'went'],
          [SECOND, 'open'],
        ]);
        const skipped = skippedEntry();
        await harness.sendings.end(ann, send(1), end, [skipped]);
        await finish(1);
        const answer = says('cannot-tell', [SECOND]);
        await harness.sendings.answer(ann, answer, jobOf(2), answeredEntry('cannot-tell'));
        const [stored, requests] = [
          await harness.sendings.findLast(ann),
          await harness.requests.load(ann),
        ];
        expect(await harness.sendings.end(ann, send(1), end, [skipped])).toBe(true);
        expect(await harness.sendings.findLast(ann)).toEqual(stored);
        expect(await harness.requests.load(ann)).toEqual(requests);
      });

      it('keeps no letter twice when a rebuild was first, and adds what only the app knows', async () => {
        await approve(1);
        await run(1);
        // The same words went to the same company before. That was another letter.
        const { byHandOnly: _, ...before } = FIRST;
        await harness.requests.addSent(ann, [{ ...before, sentAt: at(0) }]);
        await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1));
        const { version } = await storedOf(harness.requests, ann);
        const { to: _to, ...fromRecord } = before;
        await harness.requests.save(ann, version, changes({ sent: [fromRecord] }));
        await harness.sendings.end(ann, send(1), endedWith([[FIRST, 'went']]), []);
        expect((await storedOf(harness.requests, ann)).sent).toEqual([
          { ...before, sentAt: at(0) },
          { ...before, sentAt: at(20) },
        ]);
      });

      it('counts after the send was given up, for what nobody knows yet', async () => {
        await cutOffSend();
        expect(await approve(2)).toEqual({ result: 'open-question' });
        expect((await harness.sendings.findLast(ann))?.ended).toEqual({
          at: at(2),
          stopped: 'cut-off',
          mayHaveGone: 'any',
        });
        const answer = says('did-not-go', [SECOND]);
        await harness.sendings.answer(ann, answer, jobOf(3), answeredEntry('did-not-go'));

        const end = endedWith([
          [FIRST, 'went'],
          [SECOND, 'refused'],
        ]);
        expect(await harness.sendings.end(ann, send(1), end, [])).toBe(true);
        const stored = await harness.sendings.findLast(ann);
        expect(stored?.ended).toEqual({ at: at(20), mayHaveGone: 'none' });
        expect(statesOf(stored)).toMatchObject({
          [FIRST.ref]: 'went',
          [SECOND.ref]: 'waits',
          [REMINDER.ref]: 'waits',
        });
        expect((await storedOf(harness.requests, ann)).sent).toHaveLength(1);
      });

      it('saves nothing of it when one part cannot be saved', async () => {
        await approve(1);
        await run(1);
        await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1));
        const wrong = { ...skippedEntry(), details: { request: 'Broker One' } } as NewAuditEntry;
        const end = endedWith([[FIRST, 'went']]);
        await expect(harness.sendings.end(ann, send(1), end, [wrong])).rejects.toThrow();
        expect((await harness.sendings.findLast(ann))?.ended).toBeUndefined();
        expect(await harness.sendings.listInDoubt(ann)).toHaveLength(3);
        expect((await storedOf(harness.requests, ann)).sent).toEqual([]);
      });
    });

    describe('[review-approve] letters of which nobody knows whether they went', () => {
      it('stay open after the app was killed, and keep the next approval from counting', async () => {
        await cutOffSend();
        expect(await harness.sendings.listInDoubt(ann)).toHaveLength(3);
        expect(await approve(2)).toEqual({ result: 'open-question' });
        expect(await harness.sendings.find(ann, send(2))).toBeUndefined();
        expect(await harness.jobs.find(ann, jobOf(2).id)).toBeUndefined();
      });

      it('wait again after "it did not go", and go with a new approval of the new list', async () => {
        await cutOffSend();
        const version = await listVersion();
        const entry = answeredEntry('did-not-go');
        expect(
          await harness.sendings.answer(ann, says('did-not-go', TO_SEND), jobOf(2), entry),
        ).toBe('answered');
        expect(await harness.sendings.listInDoubt(ann)).toEqual([]);
        // Nothing has to be told to upstream.
        expect(await harness.jobs.find(ann, jobOf(2).id)).toBeUndefined();
        expect((await storedOf(harness.requests, ann)).sent).toEqual([]);
        expect((await harness.sendings.findLast(ann))?.letters[0]).toMatchObject({
          state: 'waits',
          said: 'did-not-go',
        });

        const old = approvalOf(3, version);
        expect(await harness.sendings.approve(old, jobOf(3), approvedEntry())).toEqual({
          result: 'look-again',
        });
        expect(await approve(3)).toEqual({ result: 'approved' });
      });

      it('are kept as letters that went after "it went", and upstream has to be told', async () => {
        await cutOffSend();
        const entry = answeredEntry('went');
        const answer = says('went', [FIRST, REMINDER]);
        expect(await harness.sendings.answer(ann, answer, jobOf(2), entry)).toBe('answered');
        // Nobody knows when they went.
        const { byHandOnly: _one, ...first } = FIRST;
        const { byHandOnly: _two, ...reminder } = REMINDER;
        expect((await storedOf(harness.requests, ann)).sent).toEqual([first, reminder]);
        expect(await harness.jobs.find(ann, jobOf(2).id)).toMatchObject({
          kind: 'act',
          arguments: { action: 'mark-sent' },
          requestedBy: owner,
        });
        expect((await harness.sendings.listInDoubt(ann)).map(({ state }) => state)).toEqual([
          'to-mark',
          'open',
          'to-mark',
        ]);
        expect(await auditActions()).toEqual(['batch-approved', 'letters-in-doubt-answered']);

        // The job failed, and the person says it once more. The letters are not kept a second time.
        const again = answeredEntry('went');
        expect(await harness.sendings.answer(ann, answer, jobOf(3), again)).toBe('answered');
        expect((await storedOf(harness.requests, ann)).sent).toHaveLength(2);

        const settled = [FIRST, REMINDER].map((each) => ({
          sendId: send(1),
          ref: each.ref,
          ...(each.followUp === undefined ? {} : { followUp: each.followUp }),
          state: 'went' as const,
        }));
        expect(await harness.sendings.settle(ann, settled)).toBe(true);
        expect(await harness.sendings.settle(ann, settled)).toBe(false);
        expect((await harness.sendings.listInDoubt(ann)).map((each) => each.ref)).toEqual([
          SECOND.ref,
        ]);
        expect((await storedOf(harness.requests, ann)).sent).toHaveLength(2);
      });

      it.each([
        ['send-again', 'waits', 0],
        ['count-as-sent', 'to-mark', 1],
      ] as const)(
        'can only then be answered with "%s" when the person cannot tell',
        async (said, state, kept) => {
          await cutOffSend();
          const answer = async (word: Said, job: number): Promise<string> =>
            harness.sendings.answer(ann, says(word, [FIRST]), jobOf(job), answeredEntry(word));
          expect(await answer(said, 2)).toBe('look-again');
          expect(await answer('cannot-tell', 2)).toBe('answered');
          expect((await harness.sendings.listInDoubt(ann))[0]).toMatchObject({
            state: 'cannot-tell',
            letter: { text: FIRST.text },
          });
          expect(await answer(said, 2)).toBe('answered');
          expect(statesOf(await harness.sendings.findLast(ann))[FIRST.ref]).toBe(state);
          expect((await storedOf(harness.requests, ann)).sent).toHaveLength(kept);
        },
      );

      it('are listed with the last thing that somebody said about them', async () => {
        expect(await harness.sendings.listAnswered(ann)).toEqual([]);
        await cutOffSend();
        expect(await harness.sendings.listAnswered(ann)).toEqual([]);
        const say = async (word: Said, letters: readonly WaitingLetter[], job: number) => {
          const entry = answeredEntry(word);
          const answered = harness.sendings.answer(ann, says(word, letters), jobOf(job), entry);
          expect(await answered).toBe('answered');
        };
        await say('cannot-tell', [FIRST, SECOND], 2);
        await say('went', [REMINDER], 3);
        await say('count-as-sent', [FIRST], 4);
        const expected = [
          [FIRST, 'count-as-sent'],
          [SECOND, 'cannot-tell'],
          [REMINDER, 'went'],
        ] as const;
        const listed = expected.map(([{ brokerName, followUp, ref }, said]) => ({
          ...{ ref, brokerName, said },
          ...(followUp === undefined ? {} : { followUp }),
          fingerprint: expect.any(String) as string,
        }));
        expect(await harness.sendings.listAnswered(ann)).toEqual(listed);
        // It stays so once upstream counts the letter as well.
        const sendId = send(1);
        await harness.sendings.settle(ann, [{ sendId, ref: FIRST.ref, state: 'went' }]);
        expect(await harness.sendings.listAnswered(ann)).toEqual(listed);
        expect(await harness.sendings.listAnswered(ben)).toEqual([]);

        // The letter that is kept is that very one.
        const { sent, requests } = await storedOf(harness.requests, ann);
        const answered = await harness.sendings.listAnswered(ann);
        const counted = countedAsSent({ requests, sent, answered, replies: [] }, testHash);
        expect([...counted.letters].map(letterName)).toEqual([letterName(FIRST)]);
      });

      describe('and that somebody answers for in one list', () => {
        type About = Partial<FirstAnswers>;
        const list = (about: About, number = 1): AnswerToList => {
          const names = (said: FirstSaid): readonly LetterId[] => (about[said] ?? []).map(idOf);
          return {
            sendId: send(number),
            about: {
              went: names('went'),
              'did-not-go': names('did-not-go'),
              'cannot-tell': names('cannot-tell'),
            },
            at: at(30),
          };
        };
        const answer = (about: About, job = 2, entries = [answeredEntry('went')]) =>
          harness.sendings.answerList(ann, list(about), jobOf(job), entries);
        /** All that an answer can change. */
        const stored = async () => ({
          sending: await harness.sendings.findLast(ann),
          inDoubt: await harness.sendings.listInDoubt(ann),
          sent: (await storedOf(harness.requests, ann)).sent,
          listVersion: await listVersion(),
          jobs: await Promise.all([2, 3].map((number) => harness.jobs.find(ann, jobOf(number).id))),
          audit: await auditActions(),
        });

        it('have all of their answers in one step, with one job that tells upstream', async () => {
          await cutOffSend();
          const said = {
            went: [FIRST],
            'did-not-go': [REMINDER],
            'cannot-tell': [SECOND],
          };
          const notes = FIRST_ANSWERS.map(answeredEntry);
          expect(await answer(said, 2, notes)).toBe('answered');
          const last = await harness.sendings.findLast(ann);
          expect(last?.letters.map((each) => [each.ref, each.state, each.said])).toEqual([
            [FIRST.ref, 'to-mark', 'went'],
            [SECOND.ref, 'cannot-tell', 'cannot-tell'],
            [REMINDER.ref, 'waits', 'did-not-go'],
            [BY_HAND.ref, 'waits', undefined],
            [LEFT_OUT.ref, 'waits', undefined],
          ]);
          expect(last?.ended).toEqual({ at: at(30), stopped: 'cut-off', mayHaveGone: 'any' });
          const { byHandOnly: _, ...first } = FIRST;
          expect((await storedOf(harness.requests, ann)).sent).toEqual([first]);
          expect(await harness.jobs.find(ann, jobOf(2).id)).toMatchObject({
            ...{ kind: 'act', arguments: { action: 'mark-sent' }, requestedBy: owner },
          });
          const { entries } = await harness.audit.list(ann);
          expect(
            entries
              .filter(({ action }) => action !== 'batch-approved')
              .map(({ details }) => details['said'])
              .sort(),
          ).toEqual(['cannot-tell', 'did-not-go', 'went']);
        });

        it('start no job when none of them went, and all of them wait again', async () => {
          await cutOffSend();
          const version = await listVersion();
          const notes = [answeredEntry('did-not-go')];
          expect(await answer({ 'did-not-go': TO_SEND }, 2, notes)).toBe('answered');
          expect(await harness.jobs.find(ann, jobOf(2).id)).toBeUndefined();
          expect(await harness.sendings.listInDoubt(ann)).toEqual([]);
          expect((await storedOf(harness.requests, ann)).sent).toEqual([]);
          expect(await listVersion()).not.toBe(version);
          expect(await approve(3)).toEqual({ result: 'approved' });
        });

        it('leave one open that the answer does not name', async () => {
          await cutOffSend();
          expect(await answer({ went: [FIRST] })).toBe('answered');
          expect((await harness.sendings.listInDoubt(ann)).map(({ state }) => state)).toEqual([
            'to-mark',
            'open',
            'open',
          ]);
          expect(await approve(3)).toEqual({ result: 'open-question' });
        });

        it.each([
          ['it names none', {}],
          ['one went and did not go', { went: [FIRST, SECOND], 'did-not-go': [REMINDER, SECOND] }],
          ['one went, and nobody can tell', { went: [FIRST], 'cannot-tell': [FIRST] }],
          ['one is there twice', { 'did-not-go': [FIRST, SECOND, FIRST] }],
          ['one was not to go', { went: [FIRST], 'did-not-go': [SECOND, LEFT_OUT] }],
          ['one is only for sending by hand', { went: [BY_HAND], 'did-not-go': [FIRST] }],
          ['one is unknown', { 'did-not-go': [FIRST, letter('req-00000009')] }],
          [
            'one is another letter of the same request',
            { went: [FIRST], 'did-not-go': [{ ...SECOND, followUp: 'reminder' }] },
          ],
        ] satisfies [string, About][])('change nothing at all when %s', async (_what, about) => {
          await cutOffSend();
          const before = await stored();
          expect(await answer(about)).toBe('look-again');
          expect(await stored()).toEqual(before);
        });

        it.each(['went', 'did-not-go', 'cannot-tell'] as const)(
          'change nothing when somebody has said "%s" of one since',
          async (said) => {
            await cutOffSend();
            const one = says(said, [SECOND]);
            expect(await harness.sendings.answer(ann, one, jobOf(3), answeredEntry(said))).toBe(
              'answered',
            );
            const before = await stored();
            for (const word of FIRST_ANSWERS) {
              const beside = word === 'went' ? 'did-not-go' : 'went';
              const both = { [word]: [SECOND], [beside]: [FIRST] };
              expect(await answer(both), word).toBe('look-again');
              expect(await answer({ [word]: [SECOND] }), word).toBe('look-again');
            }
            expect(await stored()).toEqual(before);
          },
        );

        it('take the same answer once, and one of two at the same moment', async () => {
          await cutOffSend();
          const [all, none] = [{ went: TO_SEND }, { 'did-not-go': TO_SEND }];
          const results = await Promise.all([
            answer(all, 2),
            answer(none, 3, [answeredEntry('did-not-go')]),
          ]);
          expect([...results].sort()).toEqual(['answered', 'look-again']);
          const isAll = results[0] === 'answered';
          const now = await stored();
          expect(now.inDoubt.map(({ state }) => state)).toEqual(
            isAll ? ['to-mark', 'to-mark', 'to-mark'] : [],
          );
          expect(now.sent).toHaveLength(isAll ? 3 : 0);
          expect(now.jobs.map((job) => job?.kind)).toEqual([isAll ? 'act' : undefined, undefined]);
          // The answer to the first press got lost, and somebody presses once more.
          expect(await answer(all, 3)).toBe('look-again');
          expect(await answer(none, 3)).toBe('look-again');
          expect(await stored()).toEqual(now);
        });

        it('get no answer while the send is at work, or from another person', async () => {
          await approve(1);
          expect(await answer({ went: [FIRST] })).toBe('on-their-way');
          await run(1);
          await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1));
          expect(await answer({ went: [FIRST] })).toBe('on-their-way');
          await finish(1);
          const before = await stored();
          const notes = [answeredEntry('went')];
          const about = list({ went: [FIRST] });
          expect(await harness.sendings.answerList(ben, about, jobOf(2), notes)).toBe('look-again');
          const other = list({ went: [FIRST] }, 9);
          expect(await harness.sendings.answerList(ann, other, jobOf(2), notes)).toBe('look-again');
          expect(await stored()).toEqual(before);
        });

        it('are saved with all that belongs to them, or not at all', async () => {
          await cutOffSend();
          const before = await stored();
          const wrong = {
            ...answeredEntry('did-not-go'),
            details: { said: 'did-not-go', letters: -1 },
          } as NewAuditEntry;
          const said = { went: [FIRST], 'did-not-go': [SECOND, REMINDER] };
          await expect(answer(said, 2, [answeredEntry('went'), wrong])).rejects.toThrow();
          expect(await stored()).toEqual(before);
          expect(await answer(said, 2)).toBe('answered');
        });

        it('have an answer also when what is stored about one is damaged', async () => {
          await approve(1);
          await harness.damage(send(1));
          await run(1);
          await finish(1);
          const notes = [answeredEntry('did-not-go')];
          expect(await answer({ 'did-not-go': [FIRST] }, 2, notes)).toBe('answered');
          expect(statesOf(await harness.sendings.findLast(ann))[FIRST.ref]).toBe('waits');
        });
      });

      describe('and of which somebody says in one list what counts', () => {
        type About = Partial<LastAnswers>;
        const list = (about: About, number = 1): AnswerToList => ({
          sendId: send(number),
          about: {
            'send-again': (about['send-again'] ?? []).map(idOf),
            'count-as-sent': (about['count-as-sent'] ?? []).map(idOf),
          },
          at: at(40),
        });
        const answer = (about: About, job = 3, entries = [answeredEntry('send-again')]) =>
          harness.sendings.answerList(ann, list(about), jobOf(job), entries);
        /** Nobody can tell of any of them, or only of these. */
        const unsure = async (letters: readonly WaitingLetter[] = TO_SEND): Promise<void> => {
          await cutOffSend();
          const one = says('cannot-tell', letters);
          const entry = answeredEntry('cannot-tell');
          expect(await harness.sendings.answer(ann, one, jobOf(2), entry)).toBe('answered');
        };
        /** All that an answer can change. */
        const stored = async () => ({
          sending: await harness.sendings.findLast(ann),
          inDoubt: await harness.sendings.listInDoubt(ann),
          sent: (await storedOf(harness.requests, ann)).sent,
          listVersion: await listVersion(),
          jobs: await Promise.all([3, 4].map((number) => harness.jobs.find(ann, jobOf(number).id))),
          audit: await auditActions(),
        });

        it('have both answers in one step, with one job that tells upstream', async () => {
          await unsure();
          const said = { 'send-again': [SECOND], 'count-as-sent': [FIRST, REMINDER] };
          expect(await answer(said, 3, LAST_ANSWERS.map(answeredEntry))).toBe('answered');
          const last = await harness.sendings.findLast(ann);
          // "Counted as sent" stays another thing than "went".
          expect(last?.letters.map((each) => [each.ref, each.state, each.said])).toEqual([
            [FIRST.ref, 'to-mark', 'count-as-sent'],
            [SECOND.ref, 'waits', 'send-again'],
            [REMINDER.ref, 'to-mark', 'count-as-sent'],
            [BY_HAND.ref, 'waits', undefined],
            [LEFT_OUT.ref, 'waits', undefined],
          ]);
          expect((await stored()).sent.map(({ ref }) => ref).sort()).toEqual(
            [FIRST.ref, REMINDER.ref].sort(),
          );
          expect(await harness.jobs.find(ann, jobOf(3).id)).toMatchObject({
            ...{ kind: 'act', arguments: { action: 'mark-sent' }, requestedBy: owner },
          });
          const { entries } = await harness.audit.list(ann);
          const words = entries.map(({ details }) => details['said']);
          expect(words.filter((word) => word !== undefined).sort()).toEqual([
            'cannot-tell',
            'count-as-sent',
            'send-again',
          ]);
        });

        it('all wait for the next approval when all go again, and no job starts', async () => {
          await unsure();
          const version = await listVersion();
          expect(await approve(3)).toEqual({ result: 'open-question' });
          expect(await answer({ 'send-again': TO_SEND })).toBe('answered');
          expect(await harness.jobs.find(ann, jobOf(3).id)).toBeUndefined();
          expect(await harness.sendings.listInDoubt(ann)).toEqual([]);
          expect((await storedOf(harness.requests, ann)).sent).toEqual([]);
          expect(await listVersion()).not.toBe(version);
          expect(await approve(4)).toEqual({ result: 'approved' });
        });

        it('leave one in doubt that the answer does not name', async () => {
          await unsure();
          expect(await answer({ 'send-again': [FIRST] })).toBe('answered');
          expect((await harness.sendings.listInDoubt(ann)).map(({ state }) => state)).toEqual([
            'cannot-tell',
            'cannot-tell',
          ]);
          expect(await approve(4)).toEqual({ result: 'open-question' });
        });

        it.each([
          ['it names none', {}],
          [
            'one goes again and counts as sent',
            { 'send-again': [FIRST], 'count-as-sent': [FIRST] },
          ],
          ['one is there twice', { 'send-again': [FIRST, FIRST] }],
          [
            'nobody has said of one that they cannot tell',
            { 'send-again': [FIRST], 'count-as-sent': [REMINDER] },
          ],
          ['one was not to go', { 'send-again': [FIRST, LEFT_OUT] }],
          ['one is only for sending by hand', { 'count-as-sent': [FIRST, BY_HAND] }],
          ['one is unknown', { 'count-as-sent': [FIRST, letter('req-00000009')] }],
          [
            'one is another letter of the same request',
            { 'send-again': [{ ...SECOND, followUp: 'reminder' }] },
          ],
        ] satisfies [string, About][])('change nothing at all when %s', async (_what, about) => {
          await unsure([FIRST, SECOND]);
          const before = await stored();
          expect(await answer(about)).toBe('look-again');
          expect(await stored()).toEqual(before);
        });

        it.each(['went', 'did-not-go', 'send-again', 'count-as-sent'] as const)(
          'change nothing when somebody has said "%s" of one since',
          async (said) => {
            await unsure();
            const one = says(said, [SECOND]);
            expect(await harness.sendings.answer(ann, one, jobOf(4), answeredEntry(said))).toBe(
              'answered',
            );
            const before = await stored();
            for (const word of LAST_ANSWERS) {
              const beside = word === 'send-again' ? 'count-as-sent' : 'send-again';
              expect(await answer({ [word]: [SECOND], [beside]: [FIRST] }), word).toBe(
                'look-again',
              );
              expect(await answer({ [word]: [SECOND] }), word).toBe('look-again');
            }
            expect(await stored()).toEqual(before);
          },
        );

        it('take the same answer once, and one of two at the same moment', async () => {
          await unsure();
          const [all, none] = [{ 'send-again': TO_SEND }, { 'count-as-sent': TO_SEND }];
          const results = await Promise.all([
            answer(all, 3),
            answer(none, 4, [answeredEntry('count-as-sent')]),
          ]);
          expect([...results].sort()).toEqual(['answered', 'look-again']);
          const isAll = results[0] === 'answered';
          const now = await stored();
          expect(now.inDoubt.map(({ state }) => state)).toEqual(
            isAll ? [] : ['to-mark', 'to-mark', 'to-mark'],
          );
          expect(now.sent).toHaveLength(isAll ? 0 : 3);
          expect(now.jobs.map((job) => job?.kind)).toEqual([undefined, isAll ? undefined : 'act']);
          // The answer to the first press got lost, and somebody presses once more.
          expect(await answer(all, 4)).toBe('look-again');
          expect(await answer(none, 3)).toBe('look-again');
          expect(await stored()).toEqual(now);
        });

        it('are saved with all that belongs to them, or not at all', async () => {
          await unsure();
          const before = await stored();
          const wrong = {
            ...answeredEntry('count-as-sent'),
            details: { said: 'count-as-sent', letters: -1 },
          } as NewAuditEntry;
          const said = { 'send-again': [FIRST], 'count-as-sent': [SECOND, REMINDER] };
          await expect(answer(said, 3, [answeredEntry('send-again'), wrong])).rejects.toThrow();
          expect(await stored()).toEqual(before);
          expect(await harness.sendings.answerList(ben, list(said), jobOf(3), [])).toBe(
            'look-again',
          );
          expect(await stored()).toEqual(before);
          expect(await answer(said)).toBe('answered');
        });
      });

      describe('and that upstream still has waiting after "it went"', () => {
        const closes = async (letters = [FIRST]): Promise<string> =>
          harness.sendings.answer(
            ann,
            says('close-anyway', letters),
            jobOf(9),
            answeredEntry('close-anyway'),
          );
        /** The job that tells upstream has failed. */
        const closed = async (letter = FIRST): Promise<void> => {
          await cutOffSend();
          const others = TO_SEND.filter((each) => each !== letter);
          const answer = says('did-not-go', others);
          await harness.sendings.answer(ann, answer, jobOf(8), answeredEntry('did-not-go'));
          await harness.sendings.answer(
            ann,
            says('went', [letter]),
            jobOf(2),
            answeredEntry('went'),
          );
          await run(2);
          await finish(2);
          expect(await closes([letter])).toBe('answered');
        };
        const approveWith = async (
          number: number,
          mayArriveTwice: readonly WaitingLetter[],
          more: Partial<Omit<Approval, 'fingerprint'>> = {},
        ) =>
          harness.sendings.approve(
            approvalOf(number, await listVersion(), more),
            jobOf(number),
            approvedEntry(),
            { mayArriveTwice },
          );

        it('can be closed only when no job is open that tells upstream', async () => {
          await cutOffSend();
          await harness.sendings.answer(
            ann,
            says('went', [FIRST]),
            jobOf(2),
            answeredEntry('went'),
          );
          const actions = await auditActions();
          expect(await closes()).toBe('still-telling');
          await run(2);
          expect(await closes()).toBe('still-telling');
          expect(statesOf(await harness.sendings.findLast(ann))[FIRST.ref]).toBe('to-mark');
          expect(await auditActions()).toEqual(actions);
          await finish(2);
          // Jobs of other people and of other kinds say nothing about it.
          const { id: _id, ...other } = { ...jobOf(3), kind: 'act', arguments: {} } as const;
          await harness.jobs.add({ ...other, id: jobOf(3).id, personId: ben });
          await harness.jobs.add({ ...jobOf(4), kind: 'prepare', arguments: {}, personId: ann });
          expect(await closes()).toBe('answered');
          expect(statesOf(await harness.sendings.findLast(ann))[FIRST.ref]).toBe('went');
          expect(await harness.jobs.find(ann, jobOf(9).id)).toBeUndefined();
        });

        it('cannot be approved again unless the person says that this very one may arrive twice', async () => {
          await closed();
          const refused = { result: 'may-arrive-twice', letters: [{ ref: FIRST.ref }] };
          expect(await approve(3)).toEqual(refused);
          expect(await approveWith(3, [SECOND, REMINDER])).toEqual(refused);
          expect(await harness.sendings.find(ann, send(3))).toBeUndefined();
          expect(await harness.jobs.find(ann, jobOf(3).id)).toBeUndefined();
          expect((await auditActions()).filter((each) => each === 'batch-approved')).toHaveLength(
            1,
          );
          // Nobody else has anything to do with it.
          const forBen = approvalOf(4, await listVersion(ben), { personId: ben });
          expect(await harness.sendings.approve(forBen, jobOf(4), approvedEntry(ben))).toEqual({
            result: 'approved',
          });
          expect(await approveWith(3, [FIRST])).toEqual({ result: 'approved' });
        });

        it('is no matter when it is left out, and another follow-up is another letter', async () => {
          await closed(REMINDER);
          const { letters } = approvalOf(3, 'list');
          const leavesOut = letters.map((each) =>
            each.ref === REMINDER.ref ? { ...each, part: 'set-aside' as const } : each,
          );
          const says = (text: string) =>
            letters.map((each) =>
              each.ref === REMINDER.ref
                ? { ...each, fingerprint: fingerprintOf({ ...REMINDER, text }, testHash) }
                : each,
            );
          expect(await approveWith(3, [])).toEqual({
            result: 'may-arrive-twice',
            letters: [{ ref: REMINDER.ref, followUp: 'reminder' }],
          });
          expect(await approveWith(3, [], { letters: leavesOut })).toEqual({ result: 'approved' });
          await run(3);
          await finish(3);
          const another = { letters: says('Something else') };
          expect(await approveWith(4, [], another)).toEqual({ result: 'approved' });
        });

        it('is refused as a first letter also when it says something else by now', async () => {
          await closed();
          const { letters } = approvalOf(3, 'list');
          const fingerprint = fingerprintOf({ ...FIRST, text: 'With a new address' }, testHash);
          const rewritten = letters.map((each) =>
            each.ref === FIRST.ref ? { ...each, fingerprint } : each,
          );
          expect(await approveWith(3, [], { letters: rewritten })).toMatchObject({
            result: 'may-arrive-twice',
          });
        });

        it('is another matter than a letter that went as it should, and can be asked for again', async () => {
          await approve(1);
          await run(1);
          await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1));
          const end = endedWith(TO_SEND.map((each) => [each, 'went'] as const));
          await harness.sendings.end(ann, send(1), end, []);
          await finish(1);
          expect(await approve(2)).toEqual({ result: 'approved' });
        });
      });

      it('cannot be answered while the send is at work, nor when they are not in doubt', async () => {
        await approve(1);
        const answer = (letters: readonly WaitingLetter[]): Promise<string> =>
          harness.sendings.answer(
            ann,
            says('did-not-go', letters),
            jobOf(2),
            answeredEntry('did-not-go'),
          );
        expect(await answer([FIRST])).toBe('on-their-way');
        await run(1);
        await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1));
        expect(await answer([FIRST])).toBe('on-their-way');
        await finish(1);
        for (const letters of [[], [BY_HAND], [FIRST, LEFT_OUT], [letter('req-00000009')]]) {
          expect(await answer(letters)).toBe('look-again');
        }
        expect(await harness.sendings.listInDoubt(ann)).toHaveLength(3);
        expect(await auditActions()).toEqual(['batch-approved']);
        expect(await answer([FIRST])).toBe('answered');
        expect(await answer([FIRST])).toBe('look-again');
      });

      it('are over when the record tells what became of them, with the letters that went kept', async () => {
        await cutOffSend();
        const settled = [
          { sendId: send(1), ref: FIRST.ref, state: 'went' as const },
          { sendId: send(1), ref: SECOND.ref, state: 'not-delivered' as const },
          { sendId: send(9), ref: FIRST.ref, state: 'went' as const },
        ];
        const version = await listVersion();
        expect(await harness.sendings.settle(ann, settled)).toBe(true);
        expect(await listVersion()).not.toBe(version);
        expect((await harness.sendings.listInDoubt(ann)).map(letterName)).toEqual([
          letterName(REMINDER),
        ]);
        const { byHandOnly: _, ...first } = FIRST;
        expect((await storedOf(harness.requests, ann)).sent).toEqual([first]);
      });

      it('are among them when what is stored about them is damaged', async () => {
        await approve(1);
        await harness.damage(send(1));
        const [found, ...others] = await harness.sendings.listInDoubt(ann);
        expect(found).toMatchObject({ ref: FIRST.ref, state: 'open' });
        expect(others).toEqual([]);
        const error: unknown = await harness.sendings
          .findLast(ann)
          .catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(UnreadableSendingError);
        expect(error).toMatchObject({ place: 'sending_letter.state' });
        await run(1);
        await finish(1);
        const entry = answeredEntry('did-not-go');
        expect(
          await harness.sendings.answer(ann, says('did-not-go', [FIRST]), jobOf(2), entry),
        ).toBe('answered');
        expect(statesOf(await harness.sendings.findLast(ann))[FIRST.ref]).toBe('waits');
      });
    });

    describe('[review-approve] [manual-send] letters that somebody sent by hand or set aside', () => {
      const act = async (
        number: number,
        action: 'mark-sent' | 'set-aside',
        letters: readonly WaitingLetter[],
        person = ann,
      ): ReturnType<SendingRepository['act']> => {
        const shown = letters.map((each) => ({
          ...idOf(each),
          fingerprint: fingerprintOf(each, testHash),
        }));
        return harness.sendings.act(person, whatToAct(action, shown), jobOf(number));
      };
      /** The job begins, and the app is killed. */
      const cutOff = async (number: number): Promise<void> => {
        await run(number);
        await finish(number);
      };
      const press = async (
        number: number,
        said?: SaidOnPage,
        more: Partial<Omit<Approval, 'fingerprint'>> = {},
      ) => {
        const approval = approvalOf(number, await listVersion(more.personId), more);
        const entry = approvedEntry(more.personId);
        return harness.sendings.approve(approval, jobOf(number), entry, said);
      };
      const shownOf = (...numbers: readonly number[]): { undoneShown: readonly JobId[] } => ({
        undoneShown: numbers.map((number) => jobOf(number).id),
      });

      it('are not approved while a job tells upstream, and nothing of that is saved', async () => {
        expect(await act(1, 'mark-sent', [FIRST])).toBe('queued');
        const { id, createdAt } = jobOf(1);
        expect(await harness.jobs.find(ann, id)).toMatchObject({
          ...{ kind: 'act', state: 'queued', requestedBy: owner, createdAt },
          arguments: {
            ...{ action: 'mark-sent', letters: [FIRST.ref] },
            shown: [fingerprintOf(FIRST, testHash)],
          },
        });
        const yes = { ...shownOf(1), mayArriveTwice: TO_SEND.map(idOf) };
        expect(await press(2, yes)).toEqual({ result: 'still-telling' });
        await run(1);
        expect(await press(2, yes)).toEqual({ result: 'still-telling' });
        expect(await harness.sendings.findLast(ann)).toBeUndefined();
        expect(await harness.jobs.find(ann, jobOf(2).id)).toBeUndefined();
        expect(await auditActions()).toEqual([]);
        // Nobody else has anything to do with it, and a job of another kind says nothing about it.
        await harness.jobs.add({ ...jobOf(3), kind: 'prepare', arguments: {}, personId: ben });
        expect(await press(4, {}, { personId: ben })).toEqual({ result: 'approved' });
        await finish(1, 'done');
        expect(await press(2)).toEqual({ result: 'approved' });
      });

      it('go only after a yes for that very letter when marking them did not work', async () => {
        await act(1, 'mark-sent', [FIRST, REMINDER]);
        await cutOff(1);
        expect(await harness.sendings.listUndone(ann)).toEqual(
          [FIRST, REMINDER].map((each) => ({
            ...{ jobId: jobOf(1).id, action: 'mark-sent' },
            letter: idOf(each),
          })),
        );
        expect(await harness.sendings.listUndone(ben)).toEqual([]);
        // A page from before that.
        const all = TO_SEND.map(idOf);
        expect(await press(2)).toEqual({ result: 'look-again' });
        expect(await press(2, { mayArriveTwice: all })).toEqual({ result: 'look-again' });
        expect(await press(2, shownOf(1))).toEqual({
          result: 'may-arrive-twice',
          letters: [FIRST, REMINDER].map(idOf),
        });
        const some = { ...shownOf(1), mayArriveTwice: [SECOND, REMINDER].map(idOf) };
        expect(await press(2, some)).toEqual({
          result: 'may-arrive-twice',
          letters: [idOf(FIRST)],
        });
        expect(await harness.sendings.findLast(ann)).toBeUndefined();
        const yes = { ...shownOf(1), mayArriveTwice: [FIRST, REMINDER].map(idOf) };
        expect(await press(2, yes)).toEqual({ result: 'approved' });
      });

      it('need that yes also when they say something else by now, and none to be left out', async () => {
        await act(1, 'mark-sent', [REMINDER]);
        await cutOff(1);
        const { letters } = approvalOf(2, 'list');
        const others = letters.map((each) => ({
          ...each,
          fingerprint: testHash.sha256(`other words for ${each.ref}`),
        }));
        expect(await press(2, shownOf(1), { letters: others })).toEqual({
          result: 'may-arrive-twice',
          letters: [idOf(REMINDER)],
        });
        const leftOut = letters.map((each) =>
          each.ref === REMINDER.ref ? { ...each, part: 'set-aside' as const } : each,
        );
        expect(await press(2, {}, { letters: leftOut })).toEqual({ result: 'approved' });
      });

      it('go after setting them aside did not work only when the page showed that', async () => {
        await act(1, 'set-aside', [SECOND]);
        await cutOff(1);
        await act(2, 'set-aside', [LEFT_OUT]);
        await cutOff(2);
        for (const shown of [{}, shownOf(2), { mayArriveTwice: TO_SEND.map(idOf) }]) {
          expect(await press(3, shown)).toEqual({ result: 'look-again' });
        }
        // The other one is left out here as well, so nobody has to know about it.
        expect(await press(3, shownOf(1))).toEqual({ result: 'approved' });
      });

      it('have nothing open once a job has done it', async () => {
        await act(1, 'mark-sent', [FIRST]);
        await cutOff(1);
        await act(2, 'set-aside', [SECOND]);
        await cutOff(2);
        await act(3, 'mark-sent', [FIRST]);
        await run(3);
        await finish(3, 'done');
        const left = [{ jobId: jobOf(2).id, action: 'set-aside', letter: idOf(SECOND) }];
        expect(await harness.sendings.listUndone(ann)).toEqual(left);
        expect(await press(4, shownOf(2))).toEqual({ result: 'approved' });
      });

      it('get no job while a send is on or a letter is in doubt', async () => {
        const both = async (number: number) => [
          await act(number, 'mark-sent', [FIRST]),
          await act(number, 'set-aside', [SECOND]),
        ];
        await approve(1);
        expect(await both(2)).toEqual(['on-their-way', 'on-their-way']);
        await run(1);
        await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1));
        expect(await both(2)).toEqual(['on-their-way', 'on-their-way']);
        await finish(1);
        expect(await both(2)).toEqual(['open-question', 'open-question']);
        const went = says('went', TO_SEND);
        await harness.sendings.answer(ann, went, jobOf(3), answeredEntry('went'));
        expect(await both(2)).toEqual(['still-telling', 'still-telling']);
        expect(await harness.jobs.find(ann, jobOf(2).id)).toBeUndefined();
        expect(await act(2, 'mark-sent', [FIRST], ben)).toBe('queued');
      });

      it('get one after a send that was lost before anything went, and none without the person', async () => {
        await approve(1);
        await cutOff(1);
        expect(await act(2, 'mark-sent', [FIRST])).toBe('queued');
        await harness.removePerson(ann);
        expect(await act(3, 'mark-sent', [FIRST])).toBe('no-such-person');
        expect(await harness.sendings.listUndone(ann)).toEqual([]);
        await expect(
          harness.sendings.act(ben, { action: 'mark-sent', letters: ['Zoe Example'] }, jobOf(4)),
        ).rejects.toThrow(JobArgumentError);
      });

      it('are approved or marked, never both, when two people press at the same moment', async () => {
        const [pressed, acted] = await Promise.all([press(1), act(2, 'mark-sent', [FIRST])]);
        expect([
          ['approved', 'on-their-way'],
          ['still-telling', 'queued'],
        ]).toContainEqual([pressed.result, acted]);
      });
    });

    describe('[replies] an answer that somebody pasted', () => {
      const ABOUT = { action: 'add-reply' } as const;
      const ANSWER = { ref: FIRST.ref, text: 'We need a copy of your passport.' };
      const give = (number: number, person = ann, answer = ANSWER) =>
        harness.sendings.act(person, ABOUT, jobOf(number), answer);
      const isHere = async (number: number): Promise<readonly boolean[]> => [
        (await harness.jobs.find(ann, jobOf(number).id)) !== undefined,
        (await harness.pastedAnswers.refFor(ann, jobOf(number).id)) !== undefined,
      ];

      it('is stored in one step with its job, for that job', async () => {
        expect(await give(1)).toBe('queued');
        expect(await isHere(1)).toEqual([true, true]);
        expect(await harness.pastedAnswers.refFor(ann, jobOf(1).id)).toBe(ANSWER.ref);
        expect(await harness.pastedAnswers.take(ann, jobOf(1).id, 0)).toMatchObject({
          text: ANSWER.text,
        });
      });

      it('[failure-contract] is not stored when its job cannot be saved, and can be added again', async () => {
        await harness.jobs.add({ ...jobOf(1), kind: 'prepare', arguments: {}, personId: ben });
        await expect(give(1)).rejects.toThrow();
        expect(await isHere(1)).toEqual([false, false]);
        expect(await give(2)).toBe('queued');
        expect(await isHere(2)).toEqual([true, true]);
      });

      it('has no job when the same words wait already, or when nothing may be queued', async () => {
        await give(1);
        expect(await give(2)).toEqual({ result: 'same-text', for: jobOf(1).id });
        expect(await isHere(2)).toEqual([false, false]);
        await run(1);
        await finish(1);
        await approve(3);
        expect(await give(4)).toBe('on-their-way');
        expect(await isHere(4)).toEqual([false, false]);
        await harness.removePerson(ben);
        expect(await give(5, ben)).toBe('no-such-person');
      });

      it('is queued once when it is added twice at the same moment', async () => {
        const all = await Promise.all([give(1), give(2)]);
        expect(all.filter((each) => each === 'queued')).toHaveLength(1);
        expect((await isHere(1)).concat(await isHere(2)).filter(Boolean)).toHaveLength(2);
      });
    });

    describe('[review-approve] reminders that somebody leaves out', () => {
      const keptBack = async (person = ann) => {
        const { damaged, requests } = await harness.requests.listKeptBack(person);
        expect(damaged).toEqual([]);
        return [...requests];
      };
      const leaveOut = async (
        number: number,
        left: readonly WaitingLetter[],
        entry?: NewAuditEntry,
      ) => {
        const { letters } = approvalOf(number, '');
        const more = {
          letters: letters.map((each) =>
            left.some(({ ref }) => ref === each.ref)
              ? { ...each, part: 'set-aside' as const }
              : each,
          ),
        };
        const approval = approvalOf(number, await listVersion(), more);
        return harness.sendings.approve(approval, jobOf(number), entry ?? approvedEntry());
      };
      const aside = (number: number, left: WaitingLetter, person = ann) =>
        harness.sendings.act(
          person,
          whatToAct('set-aside', [{ ...idOf(left), fingerprint: fingerprintOf(left, testHash) }]),
          jobOf(number),
        );
      const stays = (minute: number) => [REMINDER.ref, { reason: 'left-out', since: at(minute) }];

      it('are kept back in the same step as the approval, and no other letter is', async () => {
        expect(await leaveOut(1, [REMINDER, SECOND])).toEqual({ result: 'approved' });
        expect(await keptBack()).toEqual([stays(1)]);
        expect(await keptBack(ben)).toEqual([]);
      });

      it('are not kept back by an approval that does not count, or that sends them', async () => {
        expect(await approve(1)).toEqual({ result: 'approved' });
        expect(await keptBack()).toEqual([]);
        expect(await leaveOut(2, [REMINDER])).toMatchObject({ result: 'on-their-way' });
        expect(await keptBack()).toEqual([]);
      });

      it('are not kept back when the rest of the approval cannot be saved', async () => {
        const details = { letters: 'Zoe Example' };
        const broken = { ...approvedEntry(), details } as unknown as NewAuditEntry;
        await expect(leaveOut(1, [REMINDER], broken)).rejects.toThrow();
        expect(await keptBack()).toEqual([]);
      });

      it('are kept back in the same step as a job that sets them aside, once', async () => {
        expect(await aside(1, REMINDER)).toBe('queued');
        expect(await aside(2, REMINDER)).toBe('queued');
        expect(await aside(3, FIRST)).toBe('queued');
        expect(await keptBack()).toEqual([stays(1)]);
      });

      it('are not kept back when they were marked as sent, or the job cannot be added', async () => {
        const shown = [{ ...idOf(REMINDER), fingerprint: fingerprintOf(REMINDER, testHash) }];
        expect(await harness.sendings.act(ann, whatToAct('mark-sent', shown), jobOf(1))).toBe(
          'queued',
        );
        await expect(
          harness.sendings.act(ann, whatToAct('set-aside', shown), jobOf(1)),
        ).rejects.toThrow();
        expect(await keptBack()).toEqual([]);
      });
    });

    describe('[review-approve] the version of the list', () => {
      it('is another one when what waits changes or another copy is accepted, and only then', async () => {
        const save = async (more: Parameters<typeof changes>[0]): Promise<string> => {
          const { version } = await storedOf(harness.requests, ann);
          expect(await harness.requests.save(ann, version, changes(more))).toBe(true);
          return listVersion();
        };
        const first = await listVersion();
        expect(first).not.toBe('');
        // A look for replies that found something, and no other letter.
        expect(await save({ readAt: at(40), sent: [went('req-00000008')] })).toBe(first);
        const second = await save({ isOtherCopy: true });
        const third = await save({ waiting: WAITING });
        expect(new Set([first, second, third, await listVersion(ben)]).size).toBe(4);
      });
    });

    describe('[review-approve] the tries of a day', () => {
      it('are those of the sends that were at work since then', async () => {
        await approve(1);
        await run(1);
        expect(await harness.sendings.listTries(ann, at(0))).toEqual([]);
        await harness.sendings.begin(ann, send(1), await beginOf(harness.sendings, 1));
        const began = { beganAt: at(2), endedAt: undefined, count: 3, isOneMore: false };
        expect(await harness.sendings.listTries(ann, at(2))).toEqual([began]);
        expect(await harness.sendings.listTries(ann, at(3))).toEqual([]);
        await harness.sendings.end(ann, send(1), endedWith([]), []);
        const ended = { beganAt: at(2), endedAt: at(20), count: 2, isOneMore: false };
        expect(await harness.sendings.listTries(ann, at(20))).toEqual([ended]);
        expect(await harness.sendings.listTries(ann, at(21))).toEqual([]);
      });

      it('say which send took one more first letter along, also after it was cut off', async () => {
        const isOneMore = async (): Promise<boolean[]> => [
          ...(await harness.sendings.listTries(ann, at(0))).map((each) => each.isOneMore),
          (await harness.sendings.findLast(ann))?.isOneMore ?? false,
        ];
        await approve(1);
        await run(1);
        const begin = await beginOf(harness.sendings, 1, { isOneMore: true });
        expect(await harness.sendings.begin(ann, send(1), begin)).toBe(true);
        expect(await isOneMore()).toEqual([true, true]);
        await finish(1);
        expect(await approve(2)).toEqual({ result: 'open-question' });
        expect(await isOneMore()).toEqual([true, true]);
        // The result that comes late says that no first letter was tried.
        const end = endedWith([[REMINDER, 'went']]);
        expect(await harness.sendings.end(ann, send(1), end, [])).toBe(true);
        expect(await isOneMore()).toEqual([false, false]);
      });
    });

    it('[data-model] a deleted person takes all of it along, and nobody else does', async () => {
      await cutOffSend();
      await harness.sendings.approve(
        approvalOf(2, await listVersion(ben), { personId: ben }),
        jobOf(2),
        approvedEntry(ben),
      );
      await harness.removePerson(ann);
      expect(await harness.sendings.findLast(ann)).toBeUndefined();
      expect(await harness.sendings.listInDoubt(ann)).toEqual([]);
      expect(await harness.sendings.listTries(ann, at(0))).toEqual([]);
      expect(await harness.sendings.end(ann, send(1), endedWith([]), [])).toBe(false);
      expect((await harness.sendings.findLast(ben))?.id).toBe(send(2));
    });
  });
}
