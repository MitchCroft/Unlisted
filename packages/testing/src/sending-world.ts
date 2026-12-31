import {
  AccessService,
  asAccountId,
  asPersonId,
  asRequestRef,
  fingerprintOf,
  Sendings,
  type Actor,
  type IdGenerator,
  type Person,
  type SendId,
  type ShownOnPage,
  type WaitingLetter,
  type WhatWasShown,
} from '@unlisted/core';
import { FakeAuditRepository } from './fake-audit-repository.js';
import { FakeClock } from './fake-clock.js';
import { FakeJobRepository } from './fake-job-repository.js';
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

export const MAILBOX = testHash.sha256('mailbox');

export interface World {
  readonly clock: FakeClock;
  readonly people: FakePersonRepository;
  readonly jobs: FakeJobRepository;
  readonly logger: RecordingLogger;
  readonly requests: FakeRequestRepository;
  readonly audit: FakeAuditRepository;
  readonly sendings: FakeSendingRepository;
  readonly access: AccessService;
  readonly service: Sendings;
  readonly person: () => Promise<Person>;
  /** What a page that is built now shows, with nothing set aside. */
  readonly page: (more?: Partial<WhatWasShown>) => Promise<WhatWasShown>;
  readonly approved: (more?: Partial<WhatWasShown>) => Promise<SendId>;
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
  people.grant(zoe, helper.accountId, 'manage');
  await requests.save(zoe, '', {
    readAt: NOW,
    changed: [],
    removed: [],
    waiting,
    sent: [],
  });
  const sendings = new FakeSendingRepository({ people, jobs, requests, audit });
  const access = new AccessService(people);
  const ids = new UuidsInOrder();
  const service = new Sendings({ access, people, requests, sendings, hash: testHash, clock, ids });

  const person = async (): Promise<Person> => {
    const found = await people.find(zoe);
    if (found === undefined) throw new Error('There is no such person');
    return found;
  };
  const page = async (more: Partial<WhatWasShown> = {}): Promise<WhatWasShown> => ({
    listVersion: (await requests.load(zoe))?.lettersVersion ?? '',
    profileVersion: (await person()).profileVersion,
    letters: (await requests.listWaiting(zoe)).filter((each) => !each.byHandOnly).map(shown),
    setAside: [],
    mailbox: MAILBOX,
    sendAllTheSame: false,
    ...more,
  });
  const approved = async (more: Partial<WhatWasShown> = {}): Promise<SendId> => {
    const answer = await service.approve(owner, zoe, await page(more));
    if (!answer.ok) throw new Error(`Not approved: ${answer.reason}`);
    return answer.sendId;
  };
  const cutOff = async (sendId: SendId): Promise<void> => {
    const job = await jobs.claimNext({ mark: 'mark', startedAt: NOW, except: [] });
    if (job === undefined) throw new Error('No job waits');
    const letters = (await requests.listWaiting(zoe)).filter((each) => !each.byHandOnly);
    const begin = { jobId: job.id, at: NOW, letters, tries: letters.length };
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
    ...{ clock, people, jobs, logger, requests, audit, sendings, access, service },
    ...{ person, page, approved, cutOff },
  };
}
