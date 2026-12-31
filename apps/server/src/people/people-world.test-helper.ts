import {
  asAccountId,
  asAuditEntryId,
  asPersonId,
  type Actor,
  type NewJob,
  type NewPerson,
  type PersonId,
  type PersonProfile,
} from '@unlisted/core';
import {
  FakeFolderDetails,
  FakeJobRepository,
  FakePersonFolders,
  FakePersonRepository,
  FakeReplyRepository,
  FakeRequestRepository,
  SignInSetup,
} from '@unlisted/testing';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { loadConfig } from '../config.js';
import { as, fakeAdapters, origin, signedInByHeader } from '../test-support.js';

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

export async function world() {
  const setup = new SignInSetup();
  const people = new FakePersonRepository();
  const folders = new FakePersonFolders(people);
  await folders.setUp();
  const parts = {
    people,
    folders,
    folderDetails: new FakeFolderDetails(),
    jobRepository: new RecordingJobs(),
    requests: new FakeRequestRepository(),
    replies: new FakeReplyRepository(),
  };
  for (const [who, displayName] of [
    [owner, 'Olga Example'],
    [manager, 'Max Example'],
  ] as const) {
    const { accountId: id, role } = who;
    const login = `${displayName.slice(0, 3).toLowerCase()}@example.org`;
    await setup.accountRepository.addLocal(
      { id, role, displayName, email: login, loginName: login, passwordHash: 'made-up' },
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
  const container = compose(config, {
    ...fakeAdapters(setup),
    ...parts,
    knownPeople: people,
    accessRepository: people,
    actorSource: signedInByHeader([owner, manager, viewer, stranger, admin]),
  });
  const app = buildApp(container);
  await app.ready();

  const ask = (
    who: Actor,
    method: Method,
    url: string,
    payload?: object,
    headers: InjectOptions['headers'] = {},
  ): Promise<LightMyRequestResponse> =>
    app.inject({
      method,
      url,
      headers: { ...as(who), ...headers },
      ...(payload === undefined ? {} : { payload }),
    });

  /** Somebody of the owner whose folder is there, with a manager and a viewer. */
  const addPerson = async (id: PersonId = ZOE, given: Partial<NewPerson> = {}) => {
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
  /** What was written into the audit trail since. */
  const written = () => setup.audit.written.splice(0).map(({ id: _, ...entry }) => entry);
  written();
  return { ...parts, ...setup, setup, container, app, ask, addPerson, written };
}

export type World = Awaited<ReturnType<typeof world>>;
