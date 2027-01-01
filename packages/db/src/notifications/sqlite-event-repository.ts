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
  EventKind,
  EventPayload,
  EventRepository,
  JobId,
  Message,
  MessageAbout,
  MessagePage,
  MessagePlace,
  NewEvent,
  PageEnd,
  PageWanted,
  PersonId,
} from '@unlisted/core';
import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  ne,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import { holdFrom, toBrought, toMessage, toPage, type MessageValues } from './event-row.js';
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

  accountsNear(personId: PersonId): Promise<readonly Actor[]> {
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
        .select({ accountId: account.id, role: account.role })
        .from(account)
        .where(or(inArray(account.id, owner), inArray(account.id, helpers)))
        .orderBy(account.id)
        .all()
        .map(({ accountId, role }) => ({ accountId: accountId as AccountId, role }));
    });
  }

  admins(): Promise<readonly Actor[]> {
    return answered(() =>
      this.db
        .select({ accountId: account.id, role: account.role })
        .from(account)
        .where(and(eq(account.role, 'admin'), eq(account.status, 'active')))
        .orderBy(account.id)
        .all()
        .map(({ accountId, role }) => ({ accountId: accountId as AccountId, role })),
    );
  }

  holdOf(personId: PersonId): Promise<{ readonly since: Date } | undefined> {
    return answered(() => {
      const rows = this.db
        .select({ payload: asStored(event.payload), occurredAt: asStored(event.occurredAt) })
        .from(event)
        .where(and(holdsOf(personId), isTold))
        .all();
      return rows
        .map(({ payload, occurredAt }) =>
          holdFrom({
            payload: fromJson(payload),
            occurredAt: typeof occurredAt === 'number' ? new Date(occurredAt) : occurredAt,
          }),
        )
        .find((hold) => hold !== undefined);
    });
  }

  endHold(personId: PersonId): Promise<void> {
    return answered(() => {
      this.db
        .update(event)
        .set({ payload: { over: true } })
        .where(holdsOf(personId))
        .run();
    });
  }

  add(added: NewEvent, tell: readonly AccountId[]): Promise<AddedEvent | undefined> {
    return answered(() => {
      checkEvent(added);
      return this.db.transaction((tx) => save(tx, added, tell), { behavior: 'immediate' });
    });
  }

  broughtBy(
    personId: PersonId,
    kind: EventKind,
    jobIds: readonly JobId[],
  ): Promise<ReadonlyMap<JobId, EventPayload>> {
    return answered(() => {
      const rows = this.db
        .select({ jobId: asStored(event.jobId), payload: asStored(event.payload) })
        .from(event)
        .where(broughtBy(personId, kind, jobIds))
        .all();
      return toBrought(
        kind,
        rows.map(({ jobId, payload }) => ({ jobId, payload: fromJson(payload) })),
      );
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
    { onlyUnread, after, atMost, forAdmins }: PageWanted,
  ): Promise<MessagePage | undefined> {
    return answered(() =>
      this.db.transaction((tx) => {
        const its = itsMessages(accountId, people, forAdmins);
        if (after !== undefined && !isThere(tx, its, after.id)) return undefined;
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

  aboutOf(accountId: AccountId, id: EventId): Promise<MessageAbout | undefined> {
    return answered(() => {
      const row = this.one(accountId, id);
      if (typeof row?.personId !== 'string') return undefined;
      return { personId: asPersonId(row.personId), isForAdmins: row.kind === 'work_on_hold' };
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
    upTo: MessagePlace,
    readAt: Date | undefined,
    forAdmins?: boolean,
  ): Promise<boolean> {
    return answered(() =>
      this.db.transaction(
        (tx) => {
          if (!isThere(tx, itsMessages(accountId, people, forAdmins), upTo.id)) return false;
          const older = tx
            .select({ id: event.id })
            .from(event)
            .where(
              and(
                isAmong(people, forAdmins),
                or(
                  sql`${PLACE_IN_TIME} <= ${placeInTime(upTo)}`,
                  gt(event.occurredAt, LATEST_MESSAGE_TIME),
                ),
              ),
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
      tx.update(notification)
        .set({ readAt: null })
        .where(and(eq(notification.eventId, id), inArray(notification.accountId, tell)))
        .run();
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

const itsMessages = (
  accountId: AccountId,
  people: readonly PersonId[],
  forAdmins?: boolean,
): SQL | undefined => and(eq(notification.accountId, accountId), isAmong(people, forAdmins));

const IS_HOLD = eq(event.kind, 'work_on_hold');
/** About one of these people, or for admins only. */
const isAmong = (people: readonly PersonId[], forAdmins = false): SQL | undefined => {
  const isAbout = and(inArray(event.personId, people), ne(event.kind, 'work_on_hold'));
  return forAdmins ? or(isAbout, IS_HOLD) : isAbout;
};
const broughtBy = (
  personId: PersonId,
  kind: EventKind,
  jobIds: readonly JobId[],
): SQL | undefined =>
  and(eq(event.personId, personId), eq(event.kind, kind), inArray(event.jobId, jobIds));
const holdsOf = (personId: PersonId): SQL | undefined => and(eq(event.personId, personId), IS_HOLD);
/** Somebody was told. */
const isTold = sql`exists (select 1 from ${notification} where ${notification.eventId} = ${event.id})`;

/** Also right for a damaged time: SQLite can compare any two values. */
const PLACE_IN_TIME = sql`(${event.occurredAt}, ${event.id})`;
/** Where the message was, or where it is now when nobody can tell. */
const placeInTime = ({ id, occurredAt }: PageEnd): SQL =>
  occurredAt === undefined
    ? sql`(select its.occurred_at, its.id from event as its where its.id = ${id})`
    : sql`(${sql.param(occurredAt, event.occurredAt)}, ${id})`;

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
