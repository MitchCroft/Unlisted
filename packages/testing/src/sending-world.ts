import {
  AccessService,
  asAccountId,
  asPersonId,
  asRequestRef,
  consentFingerprint,
  CredentialStore,
  fingerprintOf,
  KeptBackReminders,
  letterName,
  mailboxFingerprint,
  mayBeSent,
  RemindersWait,
  Sendings,
  storeMailTest,
  withoutKeptBack,
  type Actor,
  type IdGenerator,
  type MailSettings,
  type Person,
  type SecretBox,
  type SendId,
  type SendingNow,
  type ShownOnPage,
  type WaitingLetter,
  type WhatWasShown,
} from '@unlisted/core';
import { FakeAuditRepository } from './fake-audit-repository.js';
import { FakeClock } from './fake-clock.js';
import { FakeCredentialRepository } from './fake-credential-repository.js';
import { FakeJobRepository } from './fake-job-repository.js';
import { FakeMailboxLookRepository } from './fake-mailbox-look-repository.js';
import { FakePersonRepository } from './fake-person-repository.js';
import { FakeRequestRepository } from './fake-request-repository.js';
import { FakeSendingRepository } from './fake-sending-repository.js';
import { RecordingLogger } from './recording-logger.js';
import { testHash } from './test-hash.js';

/** Helpers for the tests of what is approved and sent. All data is synthetic. */

const uuid = (kind: number, number: number): string =>
  `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(number).padStart(12, '0')}`;

export const NOW = new Date('2026-12-31T12:00:00Z');
export const zoe = asPersonId(uuid(1, 1));
export const owner: Actor = { accountId: asAccountId(uuid(2, 1)), role: 'user' };
export const helper: Actor = { accountId: asAccountId(uuid(2, 2)), role: 'user' };
export const stranger: Actor = { accountId: asAccountId(uuid(2, 3)), role: 'admin' };

export const letter = (number: number, more: Partial<WaitingLetter> = {}): WaitingLetter => ({
  ref: asRequestRef(`req-0000000${String(number)}`),
  kind: 'first-letter',
  brokerName: `Broker ${String(number)}`,
  to: `privacy@broker-${String(number)}.example.org`,
  subject: 'Privacy request',
  text: `Dear broker ${String(number)}, delete my data.`,
  byHandOnly: false,
  ...more,
});

export const FIRST = letter(1);
export const SECOND = letter(2);
export const REMINDER = letter(3, { followUp: 'reminder', kind: 'reminder' });
export const BY_HAND = letter(4, { byHandOnly: true });

export const shown = (each: WaitingLetter): ShownOnPage => ({
  ref: each.ref,
  ...(each.followUp === undefined ? {} : { followUp: each.followUp }),
  fingerprint: fingerprintOf(each, testHash),
});

/** As the app makes them, so that they fit in the audit trail. */
class UuidsInOrder implements IdGenerator {
  private last = 0;
  newId(): string {
    this.last += 1;
    return uuid(9, this.last);
  }
}

export const MAIL_SETTINGS: MailSettings = {
  username: 'zoe@example.org',
  sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
  reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
};
export const PASSWORD = 'made-up-app-password';
/** Opens everything that is sealed for a mailbox. Nothing here is about how it is sealed. */
export const box: SecretBox = { seal: () => 'sealed', open: () => PASSWORD };
/** What is stored of the test of a mailbox that works. */
export const PASSED = storeMailTest({ state: 'passed', refused: 0 }, NOW);
export const MAILBOX_ID = 'mailbox-1';
/** Of the one mailbox that is connected and has passed its test. */
export const MAILBOX = mailboxFingerprint(MAILBOX_ID, MAIL_SETTINGS, testHash);

export interface World {
  readonly clock: FakeClock;
  readonly people: FakePersonRepository;
  readonly mailboxes: FakeCredentialRepository;
  readonly jobs: FakeJobRepository;
  readonly logger: RecordingLogger;
  readonly requests: FakeRequestRepository;
  readonly audit: FakeAuditRepository;
  readonly sendings: FakeSendingRepository;
  readonly looks: FakeMailboxLookRepository;
  readonly remindersWait: RemindersWait;
  readonly keptBackReminders: KeptBackReminders;
  readonly access: AccessService;
  readonly service: Sendings;
  readonly ids: IdGenerator;
  readonly person: () => Promise<Person>;
  /** What a page that is built now shows, with nothing set aside. */
  readonly page: (more?: Partial<WhatWasShown>) => Promise<WhatWasShown>;
  readonly approved: (more?: Partial<WhatWasShown>) => Promise<SendId>;
  /** Everything as the job reads it now, before it does anything. All letters still wait. */
  readonly now: (more?: Partial<SendingNow>) => Promise<SendingNow>;
  /** The job of this send begins, and the app is killed. */
  readonly cutOff: (sendId: SendId) => Promise<void>;
}

/** Zoë, who agreed, with three letters that approving sends and one that it does not. */
export async function world(waiting = [FIRST, SECOND, REMINDER, BY_HAND]): Promise<World> {
  const clock = new FakeClock(NOW);
  const [people, jobs, logger] = [
    new FakePersonRepository(),
    new FakeJobRepository(),
    new RecordingLogger(),
  ];
  const [requests, audit] = [new FakeRequestRepository(), new FakeAuditRepository(clock)];
  await people.add({
    id: zoe,
    owner: owner.accountId,
    displayName: 'Zoë',
    startingSet: 'all',
    workContacts: false,
    reviewMode: 'every_batch',
    profile: { name: 'Zoë Example', email: 'zoe@example.org', place: 'uk' },
    consent: { givenBy: owner.accountId, givenAt: NOW, givenFor: 'self', wording: 'I agree' },
  });
  const mailboxes = new FakeCredentialRepository();
  await mailboxes.addMailConnection({
    ...{ id: MAILBOX_ID, personId: zoe, kind: 'smtp', preset: undefined, settings: MAIL_SETTINGS },
    ...{ lastTest: PASSED, sealedSecret: 'sealed' },
  });
  people.grant(zoe, helper.accountId, 'manage');
  await requests.save(zoe, '', {
    readAt: NOW,
    readFrom: undefined,
    changed: [],
    removed: [],
    waiting,
    sent: [],
  });
  const sendings = new FakeSendingRepository({ people, jobs, requests, audit });
  const access = new AccessService(people);
  const ids = new UuidsInOrder();
  const looks = new FakeMailboxLookRepository();
  const remindersWait = new RemindersWait({ looks, mailboxes });
  const keptBackReminders = new KeptBackReminders({ repository: requests, logger });
  const service = new Sendings({
    ...{ access, keptBackReminders, people, remindersWait, requests, sendings, clock, ids },
    mailboxes: new CredentialStore(mailboxes, box, ids),
    hash: testHash,
  });

  const person = async (): Promise<Person> => {
    const found = await people.find(zoe);
    if (found === undefined) throw new Error('There is no such person');
    return found;
  };
  const page = async (more: Partial<WhatWasShown> = {}): Promise<WhatWasShown> => {
    const { consent, profileVersion } = await person();
    const visible = withoutKeptBack(
      await requests.listWaiting(zoe),
      await keptBackReminders.of(zoe),
    );
    return {
      listVersion: (await requests.load(zoe))?.lettersVersion ?? '',
      profileVersion,
      letters: visible.filter((each) => !each.byHandOnly).map(shown),
      setAside: [],
      consent: consent === undefined ? '' : consentFingerprint(consent, testHash),
      mailbox: MAILBOX,
      sendAllTheSame: false,
      ...more,
    };
  };
  const approved = async (more: Partial<WhatWasShown> = {}): Promise<SendId> => {
    const answer = await service.approve(owner, zoe, await page(more));
    if (!answer.ok) throw new Error(`Not approved: ${answer.reason}`);
    return answer.sendId;
  };
  const now = async (more: Partial<SendingNow> = {}): Promise<SendingNow> => ({
    stage: 'start',
    person: await people.find(zoe),
    access: await access.authorise(owner, zoe, 'manage'),
    folderVersion: 1,
    mailbox: MAILBOX,
    listVersion: (await requests.load(zoe))?.lettersVersion ?? '',
    inDoubt: await sendings.listInDoubt(zoe),
    remindersWait: await remindersWait.of(zoe),
    keptBack: await keptBackReminders.of(zoe),
    waiting: await requests.listWaiting(zoe),
    ...more,
  });
  const cutOff = async (sendId: SendId): Promise<void> => {
    const job = await jobs.claimNext({ mark: 'mark', startedAt: NOW, except: [] });
    if (job === undefined) throw new Error('No job waits');
    const sending = await sendings.find(zoe, sendId);
    if (sending === undefined) throw new Error('There is no such send');
    const setAside = sending.letters.filter(({ part }) => part === 'set-aside').map(letterName);
    const waiting = (await requests.listWaiting(zoe)).filter(
      (each) => !setAside.includes(letterName(each)),
    );
    const answer = mayBeSent(sending, await now({ stage: 'set-aside', waiting }), testHash);
    if (!answer.ok) throw new Error(`It may not be sent: ${answer.reason}`);
    const { yes } = answer;
    const begin = { jobId: job.id, at: NOW, yes, tries: yes.letters.length, isOneMore: false };
    if (!(await sendings.begin(zoe, sendId, begin))) throw new Error('It did not begin');
    const end = {
      state: 'failed',
      failure: 'cut-off',
      exitCode: undefined,
      finishedAt: NOW,
    } as const;
    await jobs.finish({ id: job.id, mark: 'mark' }, end);
  };
  return {
    ...{ clock, people, mailboxes, jobs, logger, requests, audit, sendings, access, service, ids },
    ...{ keptBackReminders, looks, remindersWait, person, page, approved, now, cutOff },
  };
}
