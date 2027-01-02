import {
  AccessService,
  CredentialReader,
  Events,
  KINDS_SENT_OUTSIDE,
  Messages,
  OutsideMessages,
  SecretUnreadableError,
  asAccountId,
  asPersonId,
  asRequestRef,
  type AccountStatus,
  type Actor,
  type Channel,
  type PersonId,
  type RequestRef,
} from '@unlisted/core';
import { FakeAccountData, FakeAccountRepository } from '../auth/fake-account-repository.js';
import { FakeAccessRepository } from '../fake-access-repository.js';
import { FakeClock } from '../fake-clock.js';
import { FakeCredentialRepository } from '../fake-credential-repository.js';
import { FakeTimers } from '../fake-timers.js';
import { RecordingLogger } from '../recording-logger.js';
import { SequentialIdGenerator } from '../sequential-id-generator.js';
import { FakeChannelRepository } from './fake-channel-repository.js';
import { FakeEventRepository } from './fake-event-repository.js';
import { FakeNotifyChannel } from './fake-notify-channel.js';

/** What the tests of events and messages in the core package share. All data is synthetic. */

const actor = (id: string, role: Actor['role'] = 'user'): Actor => ({
  accountId: asAccountId(id),
  role,
});

export const messagesCast = {
  /** Ann belongs to her. */
  olive: actor('account-olive'),
  /** Ann is shared with these two. */
  manager: actor('account-manager'),
  viewer: actor('account-viewer'),
  /** Ben belongs to this one. */
  stranger: actor('account-stranger'),
  /** Its id is one of the app, because the audit trail takes no others. */
  admin: actor('0c6d3b1e-5f0a-4b7e-9d53-0000000000ad', 'admin'),
  ann: asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001'),
  ben: asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000002'),
  nobody: asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000003'),
  START: new Date('2026-12-31T08:12:00Z'),
  /** Stands for everything personal and secret. */
  MARKER: 'marker-of-something-personal',
  /** A reference of a request, as upstream makes them. */
  ref: (number: number): RequestRef => asRequestRef(`req-${String(number).padStart(8, '0')}`),
} as const;
const { olive, manager, viewer, stranger, admin, ann, ben, START } = messagesCast;

/** A repository of who may see whom, in which something can be damaged. */
export class DamageableAccess extends FakeAccessRepository {
  /** Thrown for the owner of this person, or for the share with an account. */
  readonly damage = new Map<string, Error>();

  override async findOwner(personId: PersonId): ReturnType<FakeAccessRepository['findOwner']> {
    const damage = this.damage.get(personId);
    if (damage !== undefined) throw damage;
    return super.findOwner(personId);
  }

  override async findGrant(
    ...who: Parameters<FakeAccessRepository['findGrant']>
  ): ReturnType<FakeAccessRepository['findGrant']> {
    const damage = this.damage.get(who.join(' '));
    if (damage !== undefined) throw damage;
    return super.findGrant(...who);
  }
}

export interface MessagesSetup {
  readonly clock: FakeClock;
  readonly logger: RecordingLogger;
  readonly timers: FakeTimers;
  readonly accessRepository: DamageableAccess;
  readonly repository: FakeEventRepository;
  readonly channels: FakeChannelRepository;
  readonly credentials: FakeCredentialRepository;
  readonly channel: FakeNotifyChannel;
  readonly outside: OutsideMessages;
  readonly events: Events;
  readonly messages: Messages;
  readonly setStatus: (who: Actor, status: AccountStatus) => void;
  /** Gives an account a channel that works. */
  readonly connect: (who: Actor, id: string, its?: Partial<Channel>) => Promise<void>;
  /** The ids of what an account finds in its message centre. */
  readonly inboxOf: (who: Actor) => Promise<readonly string[]>;
}

/** Ann belongs to Olive, who shares her with a manager and a viewer. Ben belongs to a stranger. */
export function messagesSetup(): MessagesSetup {
  const [clock, logger, timers] = [new FakeClock(START), new RecordingLogger(), new FakeTimers()];
  const accessRepository = new DamageableAccess();
  accessRepository
    .addPerson(ann, olive.accountId)
    .addPerson(ben, stranger.accountId)
    .grant(ann, manager.accountId, 'manage')
    .grant(ann, viewer.accountId, 'view');
  const access = new AccessService(accessRepository);
  const repository = new FakeEventRepository(accessRepository, [
    olive,
    manager,
    viewer,
    stranger,
    admin,
  ])
    .addPerson(ann)
    .addPerson(ben);
  const [channels, credentials] = [new FakeChannelRepository(), new FakeCredentialRepository()];
  const channel = new FakeNotifyChannel();
  const accounts = new FakeAccountData(clock);
  const setStatus = ({ accountId: id, role }: Actor, status: AccountStatus): void => {
    const email = `${id}@example.org`;
    accounts.accounts.set(id, {
      ...{ id, displayName: id, email, role, status },
      addressKnownBy: 'operator',
    });
    accessRepository.setActive(id, status === 'active');
  };
  for (const who of [olive, manager, viewer, stranger, admin]) setStatus(who, 'active');
  const box = {
    seal: (text: string) => `sealed:${text}`,
    open: (sealed: string) => {
      if (!sealed.startsWith('sealed:')) throw new SecretUnreadableError();
      return sealed.slice('sealed:'.length);
    },
  };
  const outside = new OutsideMessages({
    channels,
    plugins: [channel],
    secrets: new CredentialReader(credentials, box, logger),
    access,
    accounts: new FakeAccountRepository(accounts),
    timers,
    clock,
    logger,
    baseUrl: 'https://unlisted.example.org',
  });
  const ids = new SequentialIdGenerator();
  const events = new Events({ repository, access, outside, clock, ids, logger });
  const messages = new Messages({ repository, access, clock, logger });
  const connect = async (who: Actor, id: string, its: Partial<Channel> = {}): Promise<void> => {
    await channels.add({
      id,
      accountId: who.accountId,
      kind: channel.kind,
      settings: { address: `https://${id}.example.org` },
      isEnabled: true,
      kinds: KINDS_SENT_OUTSIDE,
      ...its,
    });
  };
  const inboxOf = async (who: Actor): Promise<readonly string[]> =>
    ((await messages.list(who))?.messages ?? []).map(({ id }) => id);
  return {
    clock,
    logger,
    timers,
    accessRepository,
    repository,
    channels,
    credentials,
    channel,
    outside,
    events,
    messages,
    setStatus,
    connect,
    inboxOf,
  };
}
