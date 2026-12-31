import { UnreadableMessageError, checkEvent, joinPayloads } from '@unlisted/core';
import type {
  AccessRepository,
  AccountId,
  Actor,
  AddedEvent,
  EventId,
  EventRepository,
  Message,
  MessagePage,
  NearAccount,
  NewEvent,
  PageWanted,
  PersonId,
} from '@unlisted/core';

/** Where the real databases find it when their tests damage something. */
const PLACE = 'event.payload';

/**
 * In-memory events and messages for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/notifications`). It asks `access` who is near a person, as the database looks into its
 * own tables.
 */
export class FakeEventRepository implements EventRepository {
  private readonly events = new Map<EventId, NewEvent>();
  /** When each account read each message, or undefined. */
  private readonly told = new Map<AccountId, Map<EventId, Date | undefined>>();
  private readonly people = new Set<PersonId>();
  private readonly damaged = new Set<EventId>();
  private readonly disabled = new Set<AccountId>();

  constructor(
    private readonly access: AccessRepository,
    private readonly accounts: readonly Actor[],
  ) {}

  addPerson(personId: PersonId): this {
    this.people.add(personId);
    return this;
  }

  /** The person is deleted, and everything stored about them goes with them. */
  deletePerson(personId: PersonId): this {
    this.people.delete(personId);
    for (const { id } of [...this.events.values()].filter((its) => its.personId === personId)) {
      this.events.delete(id);
      for (const messages of this.told.values()) messages.delete(id);
    }
    return this;
  }

  disable(accountId: AccountId): this {
    this.disabled.add(accountId);
    return this;
  }

  /** From now on this event cannot be read. */
  damage(id: EventId): this {
    this.damaged.add(id);
    return this;
  }

  async accountsNear(personId: PersonId): Promise<readonly NearAccount[]> {
    const near: NearAccount[] = [];
    for (const { accountId, role } of this.accounts) {
      // Damage does not hide who is near, as in a database.
      const isNear = await Promise.all([
        this.access.findOwner(personId).then((owner) => owner === accountId),
        this.access.findGrant(personId, accountId).then((grant) => grant !== undefined),
      ]).then(
        (answers) => answers.includes(true),
        () => true,
      );
      if (isNear) near.push({ accountId, role, isActive: !this.disabled.has(accountId) });
    }
    return near.sort((a, b) => (a.accountId < b.accountId ? -1 : 1));
  }

  // Async, so that a refused event is a rejection as with the real ones.
  async add(event: NewEvent, tell: readonly AccountId[]): Promise<AddedEvent | undefined> {
    await Promise.resolve();
    checkEvent(event);
    if (!this.people.has(event.personId)) return undefined;
    const same = [...this.events.values()].find(
      ({ personId, kind, jobId }) =>
        jobId !== undefined &&
        jobId === event.jobId &&
        personId === event.personId &&
        kind === event.kind,
    );
    if (same === undefined && this.events.has(event.id)) throw new Error('This id is taken');
    const id = same?.id ?? event.id;
    const { payload, hasMore } = joinPayloads(event.kind, same?.payload ?? {}, event.payload);
    if (same === undefined || hasMore) {
      this.events.set(id, structuredClone({ ...event, id, payload }));
      for (const messages of this.told.values()) if (messages.has(id)) messages.set(id, undefined);
    }
    for (const accountId of tell) {
      if (!this.accounts.some((account) => account.accountId === accountId)) continue;
      const messages = this.told.get(accountId) ?? new Map<EventId, Date | undefined>();
      this.told.set(accountId, messages);
      if (!messages.has(id)) messages.set(id, undefined);
    }
    return { id, isNew: same === undefined };
  }

  peopleOf(accountId: AccountId): Promise<readonly PersonId[]> {
    return Promise.resolve([...new Set(this.of(accountId).map(({ personId }) => personId))]);
  }

  list(
    accountId: AccountId,
    people: readonly PersonId[],
    { onlyUnread, after, atMost }: PageWanted,
  ): Promise<MessagePage | undefined> {
    const all = this.of(accountId).filter(({ personId }) => people.includes(personId));
    const start = after === undefined ? 0 : all.findIndex(({ id }) => id === after) + 1;
    if (after !== undefined && start === 0) return Promise.resolve(undefined);
    const found = all.slice(start).filter(({ isRead }) => !onlyUnread || !isRead);
    const page = found.slice(0, atMost);
    return Promise.resolve({
      messages: structuredClone(page.filter(({ id }) => !this.damaged.has(id))),
      damaged: page
        .filter(({ id }) => this.damaged.has(id))
        .map(({ id }) => ({ id, place: PLACE })),
      unread: all.filter(({ isRead }) => !isRead).length,
      after: found.length > atMost ? page.at(-1)?.id : undefined,
    });
  }

  personOf(accountId: AccountId, id: EventId): Promise<PersonId | undefined> {
    return Promise.resolve(this.one(accountId, id)?.personId);
  }

  find(accountId: AccountId, id: EventId): Promise<Message | undefined> {
    const message = this.one(accountId, id);
    return message !== undefined && this.damaged.has(id)
      ? Promise.reject(new UnreadableMessageError(PLACE))
      : Promise.resolve(structuredClone(message));
  }

  mark(accountId: AccountId, id: EventId, readAt: Date | undefined): Promise<boolean> {
    if (this.one(accountId, id) === undefined) return Promise.resolve(false);
    this.told.get(accountId)?.set(id, readAt);
    return Promise.resolve(true);
  }

  async markAll(
    accountId: AccountId,
    people: readonly PersonId[],
    upTo: EventId,
    readAt: Date | undefined,
  ): Promise<boolean> {
    const all = this.of(accountId).filter(({ personId }) => people.includes(personId));
    const start = all.findIndex(({ id }) => id === upTo);
    if (start === -1) return false;
    for (const { id } of all.slice(start)) await this.mark(accountId, id, readAt);
    return true;
  }

  private one(accountId: AccountId, id: EventId): Message | undefined {
    return this.of(accountId).find((message) => message.id === id);
  }

  /** The messages of an account, newest first. */
  private of(accountId: AccountId): readonly Message[] {
    return [...(this.told.get(accountId) ?? [])]
      .flatMap(([id, readAt]): Message[] => {
        const event = this.events.get(id);
        if (event === undefined) return [];
        const { personId, kind, payload, occurredAt } = event;
        return [{ id, personId, kind, payload, occurredAt, isRead: readAt !== undefined }];
      })
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || (a.id < b.id ? 1 : -1));
  }
}
