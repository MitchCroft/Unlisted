import { asEventId, asPersonId, checkEvent, joinPayloads, readPayload } from '@unlisted/core';
import type {
  AccountId,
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
import { and, count, desc, eq, inArray, isNull, or, sql, type Column, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import { toMessage, toPage, type MessageValues } from './event-row.js';
import { fromJson } from './stored-json.js';

const { account, event, notification, person, personAccess } = schema;

/**
 * SQLite stores any type of value in any column, and Drizzle then fails for the whole query. So the
 * columns are read as they are, and `event-row.ts` checks each row by itself.
 */
const asStored = (column: Column): SQL => sql<unknown>`${column}`;

const MESSAGE = {
  id: asStored(event.id),
  personId: asStored(event.personId),
  kind: asStored(event.kind),
  payload: asStored(event.payload),
  occurredAt: asStored(event.occurredAt),
  isRead: sql<number>`(${notification.readAt} is not null)`,
};
/** Those of the same moment have to come in the same order each time. */
const NEWEST_FIRST = [desc(event.occurredAt), desc(event.id)];

export class SqliteEventRepository implements EventRepository {
  constructor(private readonly db: Database) {}

  accountsNear(personId: PersonId): Promise<readonly NearAccount[]> {
    return answered(() => {
      const owner = this.db
        .select({ id: person.ownerAccountId })
        .from(person)
        .where(eq(person.id, personId));
      const helpers = this.db
        .select({ id: personAccess.accountId })
        .from(personAccess)
        .where(eq(personAccess.personId, personId));
      return this.db
        .select({
          accountId: account.id,
          role: account.role,
          isActive: sql<number>`(${account.status} = 'active')`,
        })
        .from(account)
        .where(or(inArray(account.id, owner), inArray(account.id, helpers)))
        .orderBy(account.id)
        .all()
        .map(({ accountId, role, isActive }) => ({
          accountId: accountId as AccountId,
          role,
          isActive: isActive === 1,
        }));
    });
  }

  add(added: NewEvent, tell: readonly AccountId[]): Promise<AddedEvent | undefined> {
    return answered(() => {
      checkEvent(added);
      return this.db.transaction((tx) => save(tx, added, tell), { behavior: 'immediate' });
    });
  }

  peopleOf(accountId: AccountId): Promise<readonly PersonId[]> {
    return answered(() =>
      this.db
        .selectDistinct({ personId: asStored(event.personId) })
        .from(notification)
        .innerJoin(event, eq(event.id, notification.eventId))
        .where(eq(notification.accountId, accountId))
        .all()
        .flatMap(({ personId }) => (typeof personId === 'string' ? [asPersonId(personId)] : [])),
    );
  }

  list(
    accountId: AccountId,
    people: readonly PersonId[],
    { onlyUnread, after, atMost }: PageWanted,
  ): Promise<MessagePage | undefined> {
    return answered(() =>
      this.db.transaction((tx) => {
        const its = itsMessages(accountId, people);
        if (after !== undefined && !isThere(tx, its, after)) return undefined;
        const unread = tx
          .select({ messages: count() })
          .from(notification)
          .innerJoin(event, eq(event.id, notification.eventId))
          .where(and(its, isNull(notification.readAt)))
          .get();
        const rows = tx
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
          .limit(atMost + 1)
          .all();
        return toPage(rows.map(typed), atMost, unread?.messages ?? 0);
      }),
    );
  }

  personOf(accountId: AccountId, id: EventId): Promise<PersonId | undefined> {
    return answered(() => {
      const row = this.one(accountId, id);
      return typeof row?.personId === 'string' ? asPersonId(row.personId) : undefined;
    });
  }

  find(accountId: AccountId, id: EventId): Promise<Message | undefined> {
    return answered(() => {
      const row = this.one(accountId, id);
      return row === undefined ? undefined : toMessage(row);
    });
  }

  mark(accountId: AccountId, id: EventId, readAt: Date | undefined): Promise<boolean> {
    return answered(() => {
      const { changes } = this.db
        .update(notification)
        .set({ readAt: readAt ?? null })
        .where(and(eq(notification.accountId, accountId), eq(notification.eventId, id)))
        .run();
      return changes > 0;
    });
  }

  markAll(
    accountId: AccountId,
    people: readonly PersonId[],
    upTo: EventId,
    readAt: Date | undefined,
  ): Promise<boolean> {
    return answered(() =>
      this.db.transaction(
        (tx) => {
          if (!isThere(tx, itsMessages(accountId, people), upTo)) return false;
          const older = tx
            .select({ id: event.id })
            .from(event)
            .where(
              and(inArray(event.personId, people), sql`${PLACE_IN_TIME} <= ${placeInTime(upTo)}`),
            );
          tx.update(notification)
            .set({ readAt: readAt ?? null })
            .where(and(eq(notification.accountId, accountId), inArray(notification.eventId, older)))
            .run();
          return true;
        },
        { behavior: 'immediate' },
      ),
    );
  }

  private one(accountId: AccountId, id: EventId): MessageValues | undefined {
    const row = this.db
      .select(MESSAGE)
      .from(notification)
      .innerJoin(event, eq(event.id, notification.eventId))
      .where(and(eq(notification.accountId, accountId), eq(notification.eventId, id)))
      .get();
    return row === undefined ? undefined : typed(row);
  }
}

type Database = BetterSQLite3Database<typeof schema>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** While this goes on, no other process can write, so what it has read stays true. */
function save(
  tx: Transaction,
  { id: newId, jobId, ...rest }: NewEvent,
  tell: readonly AccountId[],
): AddedEvent | undefined {
  const { personId, kind, payload, occurredAt } = rest;
  const its = tx.select({ id: person.id }).from(person).where(eq(person.id, personId)).get();
  if (its === undefined) return undefined;
  const same =
    jobId === undefined
      ? undefined
      : tx
          .select({ id: event.id, payload: asStored(event.payload) })
          .from(event)
          .where(and(eq(event.personId, personId), eq(event.kind, kind), eq(event.jobId, jobId)))
          .get();
  const id = same === undefined ? newId : asEventId(same.id);
  if (same === undefined) {
    tx.insert(event)
      .values({ ...rest, id, jobId: jobId ?? null })
      .run();
  } else {
    const before = readPayload(kind, fromJson(same.payload)) ?? {};
    const joined = joinPayloads(kind, before, payload);
    if (joined.hasMore) {
      tx.update(event).set({ payload: joined.payload, occurredAt }).where(eq(event.id, id)).run();
      tx.update(notification).set({ readAt: null }).where(eq(notification.eventId, id)).run();
    }
  }
  const accounts = tx
    .select({ id: account.id })
    .from(account)
    .where(inArray(account.id, tell))
    .all();
  if (accounts.length > 0) {
    tx.insert(notification)
      .values(accounts.map((each) => ({ accountId: each.id, eventId: id })))
      .onConflictDoNothing()
      .run();
  }
  return { id, isNew: same === undefined };
}

/** The driver answers at once. What it throws in here becomes a rejection. */
const answered = <Result>(work: () => Result): Promise<Result> =>
  new Promise((resolve) => {
    resolve(work());
  });

const itsMessages = (accountId: AccountId, people: readonly PersonId[]): SQL | undefined =>
  and(eq(notification.accountId, accountId), inArray(event.personId, people));

/** Also right for a damaged time: SQLite can compare any two values. */
const PLACE_IN_TIME = sql`(${event.occurredAt}, ${event.id})`;
const placeInTime = (id: EventId): SQL =>
  sql`(select its.occurred_at, its.id from event as its where its.id = ${id})`;

const isThere = (tx: Transaction, its: SQL | undefined, id: EventId): boolean =>
  tx
    .select({ id: asStored(event.id) })
    .from(notification)
    .innerJoin(event, eq(event.id, notification.eventId))
    .where(and(its, eq(event.id, id)))
    .get() !== undefined;

const typed = (
  row: Readonly<Record<Exclude<keyof typeof MESSAGE, 'isRead'>, unknown>> & {
    readonly isRead: number;
  },
): MessageValues => ({
  ...row,
  payload: fromJson(row.payload),
  occurredAt: typeof row.occurredAt === 'number' ? new Date(row.occurredAt) : row.occurredAt,
  isRead: row.isRead === 1,
});
