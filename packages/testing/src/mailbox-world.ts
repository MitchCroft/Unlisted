import {
  AccessService,
  asAccountId,
  asJobId,
  asPersonId,
  CredentialReader,
  CredentialStore,
  Mailboxes,
  MailboxTests,
  MailServerCheck,
  People,
  SecretUnreadableError,
  type Actor,
  type Job,
  type JobArguments,
  type JobHold,
  type MailboxResult,
  type MailSettings,
  type PersonId,
  type QueuesTests,
  type SecretBox,
  type SecretContext,
} from '@unlisted/core';
import { SequentialAppIds } from './auth/sequential-app-ids.js';
import { RecordingAudit } from './auth/sign-in-setup.js';
import { FakeAllowedMailServers } from './fake-allowed-mail-servers.js';
import { FakeClock } from './fake-clock.js';
import { FakeCredentialRepository } from './fake-credential-repository.js';
import { FakeMailCheck } from './fake-mail-check.js';
import { FakeNameLookup } from './fake-name-lookup.js';
import { FakeOpenJobs } from './fake-open-jobs.js';
import { FakePersonFolders } from './fake-person-folders.js';
import { FakePersonRepository } from './fake-person-repository.js';
import { FakeReplyTextReader } from './fake-reply-text-reader.js';
import { FakeTimers } from './fake-timers.js';
import { NEVER_STOPS } from './never-stops.js';
import { RecordingLogger } from './recording-logger.js';

/** Zoe, who has no mailbox yet, for the tests of saving and testing one. All data is synthetic. */

const uuid = (kind: string, number: number): string =>
  `${kind.repeat(8)}-0000-4000-8000-${String(number).padStart(12, '0')}`;

export const owner: Actor = { accountId: asAccountId(uuid('a', 1)), role: 'user' };
export const manager: Actor = { accountId: asAccountId(uuid('a', 2)), role: 'user' };
export const viewer: Actor = { accountId: asAccountId(uuid('a', 3)), role: 'user' };
export const stranger: Actor = { accountId: asAccountId(uuid('a', 4)), role: 'admin' };
export const zoe = asPersonId(uuid('b', 1));

export const PASSWORD = 'marker-password';
export const SETTINGS: MailSettings = {
  username: 'zoe@example.org',
  sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
  reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
};
/** On the internet, as far as the check of the addresses knows. Nothing here connects to it. */
export const PUBLIC = '198.17.0.1';

/** Not encryption: it remembers what it sealed. With `isLost`, it is another key. */
export class TestBox implements SecretBox {
  isLost = false;
  private readonly sealed = new Map<string, readonly [string, string]>();

  seal(plaintext: string, context: SecretContext): string {
    const name = `sealed-${String(this.sealed.size + 1)}`;
    this.sealed.set(name, [plaintext, JSON.stringify(context)]);
    return name;
  }

  open(sealed: string, context: SecretContext): string {
    const [plaintext, sealedFor] = this.sealed.get(sealed) ?? [];
    if (this.isLost || plaintext === undefined || sealedFor !== JSON.stringify(context)) {
      throw new SecretUnreadableError('refused');
    }
    return plaintext;
  }
}

export interface World {
  readonly clock: FakeClock;
  readonly timers: FakeTimers;
  readonly logger: RecordingLogger;
  readonly box: TestBox;
  readonly people: FakePersonRepository;
  readonly credentials: FakeCredentialRepository;
  readonly audit: RecordingAudit;
  readonly names: FakeNameLookup;
  readonly allowed: FakeAllowedMailServers;
  readonly openJobs: FakeOpenJobs;
  readonly mailCheck: FakeMailCheck;
  readonly reader: FakeReplyTextReader;
  /** The tests that were asked for, and have not run yet. */
  readonly queued: { readonly actor: Actor; readonly about: JobArguments }[];
  readonly service: Mailboxes;
  readonly tests: MailboxTests;
  readonly store: CredentialStore;
  /** Runs the next test that waits, as the worker does. */
  readonly runNext: (hold?: Partial<JobHold>) => Promise<unknown>;
  /** The next test cannot be put into the queue. */
  readonly failNextQueue: (error: Error) => void;
  /** What the audit trail got since. */
  readonly noted: () => readonly string[];
}

export async function world(): Promise<World> {
  const clock = new FakeClock(new Date('2026-12-31T12:00:00Z'));
  const [timers, logger, ids, box] = [
    new FakeTimers(),
    new RecordingLogger(),
    new SequentialAppIds(),
    new TestBox(),
  ];
  const people = new FakePersonRepository();
  const credentials = new FakeCredentialRepository();
  const audit = new RecordingAudit(clock);
  await people.add({
    id: zoe,
    owner: owner.accountId,
    displayName: 'Zoe',
    startingSet: 'people-search',
    workContacts: false,
    reviewMode: 'every_batch',
    profile: { name: 'Zoe Example', email: 'zoe@example.org', place: 'uk' },
    consent: undefined,
  });
  people.grant(zoe, manager.accountId, 'manage').grant(zoe, viewer.accountId, 'view');
  const access = new AccessService(people);
  const names = new FakeNameLookup()
    .set('smtp.example.org', [PUBLIC])
    .set('imap.example.org', [PUBLIC]);
  const allowed = new FakeAllowedMailServers();
  const openJobs = new FakeOpenJobs();
  const queued: World['queued'] = [];
  const failures: Error[] = [];
  const queue: QueuesTests = {
    add: (actor, personId, kind, about) => {
      const failure = failures.shift();
      if (failure !== undefined) return Promise.reject(failure);
      queued.push({ actor, about });
      openJobs.add(personId, kind);
      return Promise.resolve({ queued: true });
    },
  };
  const store = new CredentialStore(credentials, box, ids);
  const service = new Mailboxes({
    access,
    people: new People({
      repository: people,
      access,
      folders: new FakePersonFolders(people),
      audit,
      places: { places: [], countries: [], regions: [] },
      clock,
      ids,
      logger,
    }),
    repository: people,
    store,
    mailServers: new MailServerCheck({ names, allowed, timers, logger }),
    openJobs,
    queue,
    audit,
    ids,
    timers,
    logger,
    ownPorts: [3000, 5432],
  });
  const [mailCheck, reader] = [new FakeMailCheck(), new FakeReplyTextReader()];
  const tests = new MailboxTests({
    people,
    store,
    credentials: new CredentialReader(credentials, box, logger),
    mailCheck,
    reader,
    clock,
    logger,
  });
  const runNext: World['runNext'] = async (hold = {}) => {
    const next = queued.shift();
    if (next === undefined) throw new Error('No test waits');
    try {
      return await tests.run(testJob(next.about), {
        stop: NEVER_STOPS,
        confirm: () => Promise.resolve(true),
        ...hold,
      });
    } finally {
      if (queued.length === 0) openJobs.end(zoe);
    }
  };
  const noted = () => audit.written.splice(0).map(({ action }) => action);
  return {
    clock,
    timers,
    logger,
    box,
    people,
    credentials,
    audit,
    names,
    allowed,
    openJobs,
    mailCheck,
    reader,
    queued,
    service,
    tests,
    store,
    runNext,
    failNextQueue: (error) => failures.push(error),
    noted,
  };
}

export const testJob = (about: JobArguments, personId: PersonId = zoe): Job => ({
  id: asJobId('job-1'),
  personId,
  kind: 'test_mailbox',
  state: 'running',
  arguments: about,
  requestedBy: owner.accountId,
  createdAt: new Date(0),
  startedAt: new Date(0),
  finishedAt: undefined,
  exitCode: undefined,
  failure: undefined,
});

/** The mailbox of an answer that is a yes. */
export function mailboxOf(result: MailboxResult): Extract<MailboxResult, { ok: true }>['mailbox'] {
  if (!result.ok) throw new Error(`expected a mailbox, and it was refused: ${result.reason}`);
  return result.mailbox;
}
