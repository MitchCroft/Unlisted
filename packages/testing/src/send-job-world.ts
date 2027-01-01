import {
  AccessService,
  CredentialReader,
  RequestReadModel,
  SendApproved,
  StoredMailboxes,
  type Account,
  type AccountId,
  type JobArguments,
  type JobHold,
  type JobResult,
  type LetterState,
  type NewConsent,
  type PersonSettings,
  type SendApprovedParts,
  type StoredSending,
  type WaitingLetter,
} from '@unlisted/core';
import { FakeFolderDetails } from './fake-folder-details.js';
import { EVERY_BROKER, FakeUpstreamGateway } from './fake-upstream-gateway.js';
import type { KillSteps } from './kill-steps.js';
import { HELD, NEVER_STOPS } from './never-stops.js';
import { box, helper, owner, world, zoe, type World } from './sending-world.js';
import { testHash } from './test-hash.js';

/** Helpers for the tests of the job that sends what was approved. All data is synthetic. */

export interface SendJob extends World {
  readonly gateway: FakeUpstreamGateway;
  readonly folderDetails: FakeFolderDetails;
  readonly readModel: RequestReadModel;
  /** What waits in the removal tool now. */
  readonly waiting: () => Promise<readonly WaitingLetter[]>;
  /** What the mail server got since everything was set up. */
  readonly delivered: () => readonly WaitingLetter[];
  readonly parts: (more?: Partial<SendApprovedParts>) => SendApprovedParts;
  /**
   * Runs the job that waits first, saves what it says and reads the record again, as the app does after
   * each job. With `steps`, it is killed where they say, and gives nothing then.
   */
  readonly run: (options?: RunOptions) => Promise<JobResult | undefined>;
  readonly last: () => Promise<StoredSending>;
  /** What came of each letter of the last approval, by the company. */
  readonly states: () => Promise<Readonly<Record<string, LetterState>>>;
  /** What people do meanwhile. */
  readonly takeConsentBack: () => Promise<unknown>;
  readonly agreeAgain: () => Promise<unknown>;
  readonly changeDetails: (isAgreedTo?: boolean) => Promise<unknown>;
  /** The removal tool writes every letter again, with something else in it. */
  readonly rewriteLetters: () => Promise<unknown>;
  readonly choose: (settings: Partial<PersonSettings>) => Promise<unknown>;
  /** Whoever approved can still see the person, and does not own them any more. */
  readonly giveAway: () => Promise<unknown>;
  /** An admin disables the account of the owner, who approved. */
  readonly disableOwner: () => Promise<unknown>;
}

export interface RunOptions {
  readonly hold?: JobHold;
  readonly parts?: Partial<SendApprovedParts>;
  /** What the job says, in place of what the approval gave it. */
  readonly about?: JobArguments;
  readonly steps?: KillSteps;
}

const NEVER = new Promise<never>(() => undefined);

export interface Letters {
  readonly first?: number;
  /** Companies that got their letter before and asked for a document, so an answer waits for each. */
  readonly answers?: number;
}

/** Zoë, whose letters the made-up removal tool has written, in a mailbox that is connected. */
export async function sendJob({ first = 3, answers = 0 }: Letters = {}): Promise<SendJob> {
  const it = await world([]);
  const { clock, jobs, logger, mailboxes, people, requests, sendings } = it;
  let isGivenAway = false;
  let status: Account['status'] = 'active';
  const access = new AccessService({
    findOwner: (id) => (isGivenAway ? Promise.resolve(helper.accountId) : people.findOwner(id)),
    findGrant: (id, account) =>
      isGivenAway
        ? Promise.resolve({ right: 'manage', permissions: [] })
        : people.findGrant(id, account),
  });
  const accounts = {
    find: (id: AccountId): Promise<Account | undefined> =>
      Promise.resolve(
        id === owner.accountId
          ? { id, displayName: 'Zoë', email: 'zoe@example.org', role: 'user', status }
          : undefined,
      ),
  };
  const gateway = new FakeUpstreamGateway(undefined, clock, people);
  gateway.brokers = Array.from({ length: first + answers }, (_, index) => ({
    key: `fake-${String(index + 1)}`,
    name: `Company ${String(index + 1)}`,
    email: `privacy@company-${String(index + 1)}.example.org`,
  }));
  const [folderDetails, person] = [new FakeFolderDetails(), await it.person()];
  if (person.profile === undefined) throw new Error('Zoë has details');
  await gateway.setProfile(zoe, person.profile, NEVER_STOPS);
  await folderDetails.noteVersion(zoe, person.profileVersion);
  const reader = new CredentialReader(mailboxes, box, logger);
  if (answers > 0) await letCompaniesAnswer(gateway, answers);
  await gateway.prepare(zoe, EVERY_BROKER, NEVER_STOPS);
  const before = gateway.delivered.length;

  const readModel = new RequestReadModel({
    ...{ gateway, repository: requests, sendings, jobs, clock, logger },
  });
  await readModel.rebuild(zoe);

  const parts = (more: Partial<SendApprovedParts> = {}): SendApprovedParts => ({
    ...{ access, accounts, clock, folderDetails, gateway, logger, people, requests, sendings },
    remindersWait: it.remindersWait,
    keptBackReminders: it.keptBackReminders,
    mailboxes: new StoredMailboxes(mailboxes, reader, testHash),
    hash: testHash,
    ids: it.ids,
    daily: { letters: 50, timeZone: 'Etc/UTC' },
    ...more,
  });

  const run = async ({ about, hold = HELD, parts: more, steps }: RunOptions = {}): Promise<
    JobResult | undefined
  > => {
    const claimed = await jobs.claimNext({ mark: 'mark', startedAt: clock.now(), except: [] });
    if (claimed === undefined) throw new Error('No job waits');
    const job = { ...claimed, arguments: { ...claimed.arguments, ...about } };
    const given = parts(more);
    const work = async (): Promise<JobResult> => {
      const result = await new SendApproved(
        steps === undefined ? given : withSteps(given, steps),
      ).run(job, steps === undefined ? hold : steps.around('hold', hold));
      await result.saveFirst?.();
      return result;
    };
    const result = await Promise.race([work(), steps?.killed ?? NEVER]);
    const isKilled = result === 'killed';
    const failure = isKilled ? 'cut-off' : (result.failure ?? 'other');
    const isDone = !isKilled && result.outcome === 'done';
    if (!isKilled) await readModel.rebuild(zoe);
    await jobs.finish(
      { id: job.id, mark: 'mark' },
      {
        exitCode: undefined,
        finishedAt: clock.now(),
        ...(isDone ? { state: 'done' } : { state: 'failed', failure }),
      },
    );
    return isKilled ? undefined : result;
  };
  const agreed = (): NewConsent => ({
    givenBy: owner.accountId,
    givenAt: clock.now(),
    givenFor: 'self',
    wording: 'I agree again',
  });
  const takeConsentBack = (): Promise<unknown> =>
    people.takeBackConsent(zoe, { at: clock.now(), by: owner.accountId });
  const agreeAgain = async (): Promise<unknown> =>
    people.addConsent(zoe, (await it.person()).profileVersion, agreed());
  const changeDetails = async (isAgreedTo = false): Promise<unknown> => {
    const { profile, profileVersion } = await it.person();
    if (profile === undefined) throw new Error('Zoë has details');
    const change = {
      profile: { ...profile, city: 'Newtown' },
      owner: owner.accountId,
      consent: isAgreedTo ? agreed() : undefined,
    };
    return people.changeProfile(zoe, profileVersion, change);
  };
  const rewriteLetters = async (): Promise<unknown> => {
    const { profile } = await it.person();
    if (profile === undefined) throw new Error('Zoë has details');
    return gateway.setProfile(zoe, { ...profile, city: 'Elsewhere' }, NEVER_STOPS);
  };
  const choose = (settings: Partial<PersonSettings>): Promise<unknown> =>
    people.changeSettings(zoe, settings);
  const giveAway = (): Promise<unknown> => {
    isGivenAway = true;
    return Promise.resolve();
  };
  const disableOwner = (): Promise<unknown> => {
    status = 'disabled';
    return Promise.resolve();
  };
  const last = async (): Promise<StoredSending> => {
    const found = await sendings.findLast(zoe);
    if (found === undefined) throw new Error('Nothing was approved');
    return found;
  };
  return {
    ...it,
    ...{ access, takeConsentBack, agreeAgain, changeDetails, choose, giveAway, rewriteLetters },
    ...{ disableOwner, gateway, folderDetails, readModel, parts, run, last },
    waiting: async () => (await gateway.readRecord(zoe)).waiting,
    delivered: () => gateway.delivered.slice(before).map(({ letter }) => letter),
    states: async () =>
      Object.fromEntries(
        (await last()).letters.map(({ brokerName, state }) => [brokerName, state] as const),
      ),
  };
}

function withSteps(parts: SendApprovedParts, steps: KillSteps): SendApprovedParts {
  return {
    ...parts,
    sendings: steps.around('sendings', parts.sendings),
    gateway: steps.around('gateway', parts.gateway),
    mailboxes: steps.around('mailboxes', parts.mailboxes),
    folderDetails: steps.around('folderDetails', parts.folderDetails),
  };
}

async function letCompaniesAnswer(gateway: FakeUpstreamGateway, answers: number): Promise<void> {
  await gateway.prepare(zoe, { ...EVERY_BROKER, letters: answers }, NEVER_STOPS);
  const { waiting: approved } = await gateway.readRecord(zoe);
  const login = {} as Parameters<FakeUpstreamGateway['sendQueued']>[1];
  const options = { approved, chosen: EVERY_BROKER, acceptFirstLetterWarning: true };
  await gateway.sendQueued(zoe, login, options, HELD);
  for (const { ref } of approved) gateway.receive(zoe, { ref, kind: 'wants_id' });
  await gateway.readReplies(zoe, login, HELD);
}
