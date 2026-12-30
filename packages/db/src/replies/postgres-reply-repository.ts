import { FIRST_LETTERS, retentionStep } from '@unlisted/core';
import type {
  PersonId,
  Reply,
  ReplyId,
  ReplyList,
  ReplyRepository,
  RequestRef,
  RetentionLook,
  SeenMail,
  StoppedKeeping,
} from '@unlisted/core';
import { and, eq, inArray, isNotNull, lt, or, sql, type Column, type SQL } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import { inPortions } from '../requests/request-row.js';
import * as schema from '../schema/postgres.js';
import {
  HIGHEST_NUMBER,
  contentColumns,
  idsOf,
  markOf,
  marksOf,
  replyRows,
  toAge,
  toList,
  toReply,
  toSwitch,
} from './reply-row.js';

const { person, reply, seenMail } = schema;

const CONTENT = sql`(${reply.sender} is not null or ${reply.subject} is not null or ${reply.text} is not null)`;
const SUMMARY = {
  id: reply.id,
  requestRef: reply.requestRef,
  receivedAt: reply.receivedAt,
  class: reply.class,
  readAt: reply.readAt,
  noContentBecause: reply.noContentBecause,
  hasAll: sql<boolean>`(${reply.sender} is not null and ${reply.subject} is not null and ${reply.text} is not null)`,
};
const WHOLE = {
  ...SUMMARY,
  sender: reply.sender,
  subject: reply.subject,
  text: reply.text,
  isCut: reply.isCut,
  hasAttachments: reply.hasAttachments,
};

/**
 * Each statement sees what was committed before it, whatever the server's own setting is. A save relies
 * on this after it waited for the lock.
 */
const COMMITTED = { isolationLevel: 'read committed' } as const;

export class PostgresReplyRepository implements ReplyRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async notLookedAt(personId: PersonId, mailIds: readonly string[]): Promise<readonly string[]> {
    const rows = await this.db
      .select({ mail: seenMail.mail })
      .from(seenMail)
      .where(eq(seenMail.personId, personId));
    const lookedAt = new Set(rows.map(({ mail }) => mail));
    return mailIds.filter((mailId) => !lookedAt.has(markOf(mailId)));
  }

  async add(
    personId: PersonId,
    mails: readonly SeenMail[],
  ): Promise<readonly ReplyId[] | undefined> {
    return this.db.transaction(async (tx) => {
      const its = await lock(tx, personId);
      if (its === undefined) return undefined;
      const newMarks: string[] = [];
      for (const marks of inPortions(marksOf(mails))) {
        const rows = await tx
          .insert(seenMail)
          .values(marks.map((mail) => ({ personId, mail })))
          .onConflictDoNothing()
          .returning({ mail: seenMail.mail });
        newMarks.push(...rows.map(({ mail }) => mail));
      }
      const [last] = await tx
        .select({ number: sql<number | null>`max(${reply.number})` })
        .from(reply)
        .where(and(eq(reply.personId, personId), lt(reply.number, HIGHEST_NUMBER)));
      const rows = replyRows(personId, mails, newMarks, last?.number ?? 0, () =>
        toSwitch(personId, its.keeps),
      );
      for (const portion of inPortions(rows)) await tx.insert(reply).values(portion);
      return idsOf(rows);
    }, COMMITTED);
  }

  async list(personId: PersonId, ref?: RequestRef): Promise<ReplyList> {
    return toList(
      await this.db
        .select(SUMMARY)
        .from(reply)
        .where(
          and(
            eq(reply.personId, personId),
            ref === undefined ? undefined : is(reply.requestRef, ref),
          ),
        )
        .orderBy(reply.receivedAt, reply.number, reply.id),
    );
  }

  async find(personId: PersonId, id: ReplyId): Promise<Reply | undefined> {
    const [row] = await this.db.select(WHOLE).from(reply).where(itsReply(personId, id));
    return row === undefined ? undefined : toReply(personId, row);
  }

  async markRead(personId: PersonId, id: ReplyId, readAt: Date): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(reply)
        .set({ readAt: sql`coalesce(${reply.readAt}, ${sql.param(readAt, reply.readAt)})` })
        .where(itsReply(personId, id))
        .returning({ id: reply.id });
      return rows.length > 0;
    }, COMMITTED);
  }

  async keepsContent(personId: PersonId): Promise<boolean | undefined> {
    const [row] = await this.db
      .select({ keeps: person.keepsReplies })
      .from(person)
      .where(eq(person.id, personId));
    return row === undefined ? undefined : toSwitch(personId, row.keeps);
  }

  async startKeeping(personId: PersonId): Promise<boolean> {
    return this.db.transaction((tx) => setSwitch(tx, personId, true), COMMITTED);
  }

  async stopKeeping(personId: PersonId, atMost: number): Promise<StoppedKeeping | undefined> {
    return this.db.transaction(async (tx) => {
      if ((await lock(tx, personId)) === undefined) return undefined;
      const its = and(eq(reply.personId, personId), CONTENT);
      const replies = await tx.$count(reply, its);
      if (replies > atMost) return { stopped: false, replies };
      await setSwitch(tx, personId, false);
      await tx.update(reply).set(contentColumns('switched-off')).where(its);
      return { stopped: true };
    }, COMMITTED);
  }

  async removeOld(look: RetentionLook): Promise<number> {
    return this.db.transaction(async (tx) => {
      const { storedAt, oldNotedAt } = reply;
      const found = await tx
        .select({ id: reply.id, storedAt, oldNotedAt })
        .from(reply)
        .where(
          and(
            CONTENT,
            or(
              lt(storedAt, look.oldSoonBefore),
              lt(storedAt, FIRST_LETTERS),
              isNotNull(oldNotedAt),
              sql`not isfinite(${storedAt})`,
            ),
          ),
        )
        // What something else changes at this moment waits for the next look. So this never waits for
        // anybody while others wait for it.
        .for('update', { skipLocked: true });
      const rows = found.map((row) => ({ id: row.id, step: retentionStep(toAge(row), look) }));
      const set = async (
        step: ReturnType<typeof retentionStep>,
        values: Changes,
      ): Promise<number> => {
        const its = rows.filter((each) => each.step === step).map(({ id }) => id);
        for (const portion of inPortions(its)) {
          await tx.update(reply).set(values).where(inArray(reply.id, portion));
        }
        return its.length;
      };
      await set('note', { oldNotedAt: look.now });
      await set('forget-note', { oldNotedAt: null });
      await set('start-again', { storedAt: look.now, oldNotedAt: null });
      return set('delete', contentColumns('too-old'));
    }, COMMITTED);
  }
}

type Transaction = Parameters<Parameters<PostgresDatabase['transaction']>[0]>[0];
type Changes = Partial<typeof reply.$inferInsert>;

/** Postgres refuses a question with the character 0 in it. Nothing that is stored has it. */
const is = (column: Column, value: string): SQL =>
  value.includes('\0') ? sql`false` : eq(column, value);

/** Both have to fit: an id alone may be somebody else's. */
const itsReply = (personId: PersonId, id: ReplyId): SQL | undefined =>
  and(is(reply.id, id), eq(reply.personId, personId));

/** Saves for one person take turns, and the person stays until the end. Undefined when there is none. */
async function lock(
  tx: Transaction,
  personId: PersonId,
): Promise<{ readonly keeps: boolean } | undefined> {
  const [its] = await tx
    .select({ keeps: person.keepsReplies })
    .from(person)
    .where(eq(person.id, personId))
    .for('no key update');
  return its;
}

async function setSwitch(
  tx: Transaction,
  personId: PersonId,
  keepsReplies: boolean,
): Promise<boolean> {
  const rows = await tx
    .update(person)
    .set({ keepsReplies })
    .where(eq(person.id, personId))
    .returning({ id: person.id });
  return rows.length > 0;
}
