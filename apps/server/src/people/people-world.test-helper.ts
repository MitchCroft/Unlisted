import {
  asAccountId,
  asAuditEntryId,
  asPersonId,
  type Actor,
  type LargeRecords,
  type NewAuditEntry,
  type NewJob,
  type NewPerson,
  type PersonId,
  type PersonProfile,
} from '@unlisted/core';
import {
  FakeCredentialRepository,
  FakeEventRepository,
  FakeNameLookup,
  type FakeClock,
  FakeFolderDetails,
  FakeJobRepository,
  FakePastedAnswerRepository,
  FakePersonFolders,
  FakePersonRepository,
  FakeRecordSizes,
  FakeMailboxLookRepository,
  FakeReplyRepository,
  FakeRequestRepository,
  type FakeTimers,
  FakeSendingRepository,
  FakeWaitingFormRepository,
  type RecordingLogger,
  SignInSetup,
} from '@unlisted/testing';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { loadConfig } from '../config.js';
import { as, fakeAdapters, origin, signedInByHeader } from '../test-support.js';
import type { LettersSoFar } from '../worker/letters-so-far.js';
import type { RequestAnswers } from '../requests/request-answers.js';

/** The real app on fakes, for the tests of the routes about people. All data is synthetic. */

const actor = (digit: string, role: Actor['role'] = 'user'): Actor => ({
  accountId: asAccountId(`acc00000-0000-4000-8000-00000000000${digit}`),
  role,
});
export const owner = actor('1');
export const manager = actor('2');
export const viewer = actor('3');
export const stranger = actor('4');
export const admin = actor('5', 'admin');

export const ZOE = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');
export const NOBODY = asPersonId('0b7f0c52-9d38-4c3f-8f51-999999999999');

export const DETAILS = {
  name: 'Zoe Example',
  email: 'zoe@example.org',
  city: 'York',
  country: 'United Kingdom',
  place: 'uk',
} as const satisfies PersonProfile;

/** Remembers what was put into the queue. */
class RecordingJobs extends FakeJobRepository {
  readonly queued: NewJob[] = [];

  override async add(job: NewJob): Promise<void> {
    await super.add(job);
    this.queued.push(job);
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

type Written = Omit<NewAuditEntry, 'id'>;

export interface World {
  readonly people: FakePersonRepository;
  readonly folders: FakePersonFolders;
  readonly folderDetails: FakeFolderDetails;
  readonly jobRepository: RecordingJobs;
  readonly credentialRepository: FakeCredentialRepository;
  /** `smtp.example.org` and `imap.example.org` are on the internet. Nothing connects to them. */
  readonly names: FakeNameLookup;
  readonly requests: FakeRequestRepository;
  readonly replies: FakeReplyRepository;
  readonly looks: FakeMailboxLookRepository;
  readonly pastedAnswers: FakePastedAnswerRepository;
  readonly waitingForms: FakeWaitingFormRepository;
  readonly sendings: FakeSendingRepository;
  readonly events: FakeEventRepository;
  readonly requestAnswers: RequestAnswers;
  readonly lettersSoFar: LettersSoFar;
  /** Nobody has a record until a test sets a size, and `largeRecords` has to look. */
  readonly recordSizes: FakeRecordSizes;
  readonly largeRecords: LargeRecords;
  /** The operator starts the app again with another `LETTERS_A_DAY`. */
  readonly changeLettersADay: (letters: number) => void;
  readonly clock: FakeClock;
  readonly timers: FakeTimers;
  readonly logger: RecordingLogger;
  readonly ask: (
    who: Actor,
    method: Method,
    url: string,
    payload?: object,
    headers?: InjectOptions['headers'],
  ) => Promise<LightMyRequestResponse>;
  /** Somebody of the owner whose folder is there, with a manager and a viewer. */
  readonly addPerson: (id?: PersonId, given?: Partial<NewPerson>) => Promise<void>;
  readonly audit: SignInSetup['audit'];
  readonly accounts: SignInSetup['accountRepository'];
  /** What was written into the audit trail since. */
  readonly written: () => readonly Written[];
}

/** `holdOf` is what the jobs would say. */
export async function world(jobParts: Parameters<typeof buildApp>[1] = {}): Promise<World> {
  const setup = new SignInSetup();
  const people = new FakePersonRepository();
  const folders = new FakePersonFolders(people);
  await folders.setUp();
  const replies = new FakeReplyRepository();
  const requests = new FakeRequestRepository(undefined, replies);
  const jobRepository = new RecordingJobs();
  const pastedAnswers = new FakePastedAnswerRepository(jobRepository);
  const parts = {
    people,
    folders,
    folderDetails: new FakeFolderDetails(),
    jobRepository,
    credentialRepository: new FakeCredentialRepository(),
    names: new FakeNameLookup()
      .set('smtp.example.org', ['198.17.0.1'])
      .set('imap.example.org', ['198.17.0.2']),
    requests,
    replies,
    looks: new FakeMailboxLookRepository(),
    recordSizes: new FakeRecordSizes(),
    pastedAnswers,
    waitingForms: new FakeWaitingFormRepository(),
    events: new FakeEventRepository(people, [owner, manager, viewer, stranger, admin]),
    sendings: new FakeSendingRepository({
      people,
      jobs: jobRepository,
      requests,
      audit: setup.audit,
      pastedAnswers,
      replies,
    }),
  };
  for (const [who, displayName] of [
    [owner, 'Olga Example'],
    [manager, 'Max Example'],
  ] as const) {
    const { accountId: id, role } = who;
    const login = `${displayName.slice(0, 3).toLowerCase()}@example.org`;
    await setup.accountRepository.addLocal(
      {
        ...{ id, role, displayName, email: login, loginName: login, passwordHash: 'made-up' },
        addressKnownBy: 'admin',
      },
      {
        id: asAuditEntryId(setup.ids.newId()),
        personId: undefined,
        accountId: undefined,
        action: 'account-added',
        details: { account: id, role },
      },
    );
  }
  const config = loadConfig({
    BASE_URL: origin,
    DATA_ROOT: '/made-up-folder',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const daily = { ...config.daily };
  const container = compose(
    { ...config, daily },
    {
      ...fakeAdapters(setup),
      ...parts,
      openJobs: parts.jobRepository,
      knownPeople: people,
      accessRepository: people,
      actorSource: signedInByHeader([owner, manager, viewer, stranger, admin]),
    },
  );
  const app = buildApp(container, jobParts);
  await app.ready();

  const ask: World['ask'] = (who, method, url, payload, headers = {}) =>
    app.inject({
      method,
      url,
      headers: { ...as(who), ...headers },
      ...(payload === undefined ? {} : { payload }),
    });

  const addPerson: World['addPerson'] = async (id = ZOE, given = {}) => {
    await people.add({
      id,
      owner: owner.accountId,
      displayName: 'Zoe',
      startingSet: 'people-search',
      workContacts: false,
      reviewMode: 'every_batch',
      profile: DETAILS,
      consent: undefined,
      ...given,
    });
    await folders.create(id);
    people.grant(id, manager.accountId, 'manage').grant(id, viewer.accountId, 'view');
  };
  const written = () => setup.audit.written.splice(0).map(({ id: _, ...entry }) => entry);
  written();
  const { clock, logger, timers } = setup;
  const { largeRecords, lettersSoFar, requestAnswers } = container;
  return {
    ...{ ...parts, clock, timers, logger, ask, addPerson, written },
    ...{ largeRecords, lettersSoFar, requestAnswers },
    changeLettersADay: (letters) => {
      daily.letters = letters;
    },
    ...{ audit: setup.audit, accounts: setup.accountRepository },
  };
}
