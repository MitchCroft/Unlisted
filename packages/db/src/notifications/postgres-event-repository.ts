import {
  LATEST_MESSAGE_TIME,
  asEventId,
  asPersonId,
  checkEvent,
  joinPayloads,
  readPayload,
} from '@unlisted/core';
import type {
  AccountId,
  Actor,
  AddedEvent,
  EventId,
  EventRepository,
  Message,
  MessagePage,
  MessagePlace,
  NewEvent,
  PageEnd,
  PageWanted,
  PersonId,
} from '@unlisted/core';
import { and, count, desc, eq, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import * as schema from '../schema/postgres.js';
import { toMessage, toPage, type MessageValues } from './event-row.js';

const { account, event, notification, person, personAccess } = schema;

const MESSAGE = {
  id: event.id,
  personId: event.personId,
  kind: event.kind,
  payload: event.payload,
  occurredAt: event.occurredAt,
  isRead: sql<boolean>`(${notification.readAt} is not null)`,
};
/** Those of the same moment have to come in the same order each time. */
const NEWEST_FIRST = [desc(event.occurredAt), desc(event.id)];

/** All statements see the same state of the database. */
const AT_ONCE = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
/**
 * Each statement sees what was committed before it, whatever the server's own setting is. A save relies
 * on this after it waited for another one of the same event.
 */
const COMMITTED = { isolationLevel: 'read committed' } as const;

export class PostgresEventRepository implements EventRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async accountsNear(personId: PersonId): Promise<readonly Actor[]> {
    const owner = this.db
      .select({ id: person.ownerAccountId })
      .from(person)
      .where(eq(person.id, personId));
    const helpers = this.db
      .select({ id: personAccess.accountId })
      .from(personAccess)
      .where(eq(personAccess.personId, personId));
    const rows = await this.db
      .select({ accountId: account.id, role: account.role })
      .from(account)
      .where(or(inArray(account.id, owner), inArray(account.id, helpers)))
      .orderBy(account.id);
    return rows.map((row) => ({ ...row, accountId: row.accountId as AccountId }));
  }

  async add(added: NewEvent, tell: readonly AccountId[]): Promise<AddedEvent | undefined> {
    checkEvent(added);
    return this.db.transaction((tx) => save(tx, added, tell), COMMITTED);
  }

  async peopleOf(accountId: AccountId): Promise<readonly PersonId[]> {
    const rows = await this.db
      .selectDistinct({ personId: event.personId })
      .from(notification)
      .innerJoin(event, eq(event.id, notification.eventId))
      .where(eq(notification.accountId, accountId));
    return rows.map(({ personId }) => asPersonId(personId));
  }

  async list(
    accountId: AccountId,
    people: readonly PersonId[],
    { onlyUnread, after, atMost }: PageWanted,
  ): Promise<MessagePage | undefined> {
    return this.db.transaction(async (tx) => {
      const its = itsMessages(accountId, people);
      if (after !== undefined && !(await isThere(tx, its, after.id))) return undefined;
      const [unread] = await tx
        .select({ messages: count() })
        .from(notification)
        .innerJoin(event, eq(event.id, notification.eventId))
        .where(and(its, isNull(notification.readAt)));
      const rows = await tx
        .select(MESSAGE)
        .from(notification)
        .innerJoin(event, eq(event.id, notification.eventId))
        .where(
          and(
            its,
            onlyUnread ? isNull(notification.readAt) : undefined,
            after === undefined ? undefined : sql`${PLACE_IN_TIME} < ${placeInTime(after)}`,
          ),
        )
        .orderBy(...NEWEST_FIRST)
        .limit(atMost + 1);
      return toPage(rows, atMost, unread?.messages ?? 0);
    }, AT_ONCE);
  }

  async personOf(accountId: AccountId, id: EventId): Promise<PersonId | undefined> {
    const row = await this.one(accountId, id);
    return typeof row?.personId === 'string' ? asPersonId(row.personId) : undefined;
  }

  async find(accountId: AccountId, id: EventId): Promise<Message | undefined> {
    const row = await this.one(accountId, id);
    return row === undefined ? undefined : toMessage(row);
  }

  async mark(accountId: AccountId, id: EventId, readAt: Date | undefined): Promise<boolean> {
    if (!isStorable(id)) return false;
    const rows = await this.db
      .update(notification)
      .set({ readAt: readAt ?? null })
      .where(and(eq(notification.accountId, accountId), eq(notification.eventId, id)))
      .returning({ id: notification.eventId });
    return rows.length > 0;
  }

  async markAll(
    accountId: AccountId,
    people: readonly PersonId[],
    upTo: MessagePlace,
    readAt: Date | undefined,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (!(await isThere(tx, itsMessages(accountId, people), upTo.id))) return false;
      const older = tx
        .select({ id: event.id })
        .from(event)
        .where(
          and(
            inArray(event.personId, people),
            or(
              sql`${PLACE_IN_TIME} <= ${placeInTime(upTo)}`,
              gt(event.occurredAt, LATEST_MESSAGE_TIME),
            ),
          ),
        );
      await tx
        .update(notification)
        .set({ readAt: readAt ?? null })
        .where(and(eq(notification.accountId, accountId), inArray(notification.eventId, older)));
      return true;
    }, COMMITTED);
  }

  private async one(accountId: AccountId, id: EventId): Promise<MessageValues | undefined> {
    if (!isStorable(id)) return undefined;
    const [row] = await this.db
      .select(MESSAGE)
      .from(notification)
      .innerJoin(event, eq(event.id, notification.eventId))
      .where(and(eq(notification.accountId, accountId), eq(notification.eventId, id)));
    return row;
  }
}

type Transaction = Parameters<Parameters<PostgresDatabase['transaction']>[0]>[0];

async function save(
  tx: Transaction,
  { id: newId, jobId, ...rest }: NewEvent,
  tell: readonly AccountId[],
): Promise<AddedEvent | undefined> {
  const { personId, kind, payload, occurredAt } = rest;
  // The person and the accounts stay until the end, so that no foreign key can fail.
  const [its] = await tx
    .select({ id: person.id })
    .from(person)
    .where(eq(person.id, personId))
    .for('key share');
  if (its === undefined) return undefined;
  const accounts = await tx
    .select({ id: account.id })
    .from(account)
    .where(inArray(account.id, tell))
    .orderBy(account.id)
    .for('key share');

  // Another process may be saving the same one: this waits for it, and then finds it.
  const [inserted] = await tx
    .insert(event)
    .values({ ...rest, id: newId, jobId: jobId ?? null })
    .onConflictDoNothing({ target: [event.personId, event.kind, event.jobId] })
    .returning({ id: event.id });
  let id = newId;
  if (inserted === undefined && jobId !== undefined) {
    const [same] = await tx
      .select({ id: event.id, payload: event.payload })
      .from(event)
      .where(and(eq(event.personId, personId), eq(event.kind, kind), eq(event.jobId, jobId)))
      .for('update');
    // Nothing deletes an event but the person, who cannot go now.
    if (same === undefined) throw new Error('An event that is there cannot be found');
    id = asEventId(same.id);
    const joined = joinPayloads(kind, readPayload(kind, same.payload) ?? {}, payload);
    if (joined.hasMore) {
      await tx.update(event).set({ payload: joined.payload, occurredAt }).where(eq(event.id, id));
      await tx
        .update(notification)
        .set({ readAt: null })
        .where(and(eq(notification.eventId, id), inArray(notification.accountId, tell)));
    }
  }
  if (accounts.length > 0) {
    await tx
      .insert(notification)
      .values(accounts.map((each) => ({ accountId: each.id, eventId: id })))
      .onConflictDoNothing();
  }
  return { id, isNew: inserted !== undefined };
}

const itsMessages = (accountId: AccountId, people: readonly PersonId[]): SQL | undefined =>
  and(eq(notification.accountId, accountId), inArray(event.personId, people));

const PLACE_IN_TIME = sql`(${event.occurredAt}, ${event.id})`;
/** Where the message was, or where it is now when nobody can tell. */
const placeInTime = ({ id, occurredAt }: PageEnd): SQL =>
  occurredAt === undefined
    ? sql`(select its.occurred_at, its.id from event as its where its.id = ${id})`
    : sql`(${sql.param(occurredAt, event.occurredAt)}, ${id})`;

/** Postgres refuses a question with the character 0 in it. Nothing that is stored has it. */
const isStorable = (id: EventId): boolean => !id.includes('\0');

async function isThere(tx: Transaction, its: SQL | undefined, id: EventId): Promise<boolean> {
  if (!isStorable(id)) return false;
  const rows = await tx
    .select({ id: event.id })
    .from(notification)
    .innerJoin(event, eq(event.id, notification.eventId))
    .where(and(its, eq(event.id, id)));
  return rows.length > 0;
}
