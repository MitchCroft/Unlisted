import { FIRST_LETTERS, MOST_TRIES, asReplyId, asRequestRef, retentionStep } from '@unlisted/core';
import type {
  ChosenReplyTexts,
  FetchedTexts,
  PasteResult,
  PersonId,
  ReadInLook,
  Reply,
  ReplyContent,
  ReplyId,
  ReplyList,
  ReplyRepository,
  ReplyTexts,
  ReplyWithoutText,
  RequestRef,
  RetentionLook,
  SeenMail,
} from '@unlisted/core';
import { and, eq, inArray, isNotNull, like, lt, or, sql, type Column, type SQL } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import { inPortions } from '../requests/request-row.js';
import * as schema from '../schema/postgres.js';
import {
  ANY_DOUBT,
  HIGHEST_NUMBER,
  chosenIn,
  contentColumns,
  firstTry,
  marksOf,
  marksToKeep,
  notDone,
  replyRows,
  toAge,
  toAskFor,
  toList,
  toReply,
  toReplyTexts,
  whatToPaste,
  whatToSave,
  withDoubt,
  withoutText,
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
  origin: reply.origin,
  forOwnerOnly: reply.forOwnerOnly,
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

const MARK = { mail: seenMail.mail, tries: seenMail.tries, isDone: seenMail.isDone };
const MAIL = [seenMail.personId, seenMail.mail];
/** In the order of its index. */
const LINE = [reply.personId, reply.requestRef, reply.historyLine, reply.lineHash];
const ONE_MORE_TRY = {
  tries: sql`${seenMail.tries} + 1`,
  isDone: sql`${seenMail.isDone} or ${seenMail.tries} + 1 >= ${MOST_TRIES}`,
};

/**
 * Each statement sees what was committed before it, whatever the server's own setting is. A save relies
 * on this after it waited for the lock.
 */
const COMMITTED = { isolationLevel: 'read committed' } as const;

export class PostgresReplyRepository implements ReplyRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async notLookedAt(personId: PersonId, mailIds: readonly string[]): Promise<readonly string[]> {
    const rows = await this.db.select(MARK).from(seenMail).where(eq(seenMail.personId, personId));
    return toAskFor(mailIds, rows);
  }

  async add(
    personId: PersonId,
    mails: readonly SeenMail[],
    read?: ReadInLook,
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
      for (const marks of inPortions(marksToKeep(read))) {
        await tx
          .insert(seenMail)
          .values(marks.map((mail) => ({ personId, mail, ...notDone })))
          .onConflictDoNothing();
      }
      const [last] = await tx
        .select({ number: sql<number | null>`max(${reply.number})` })
        .from(reply)
        .where(and(eq(reply.personId, personId), lt(reply.number, HIGHEST_NUMBER)));
      const rows = replyRows(personId, mails, newMarks, last?.number ?? 0, its.texts);
      const added: ReplyId[] = [];
      for (const portion of inPortions(rows)) {
        const its = await tx
          .insert(reply)
          .values(portion)
          .onConflictDoNothing({ target: LINE })
          .returning({ id: reply.id });
        added.push(...its.map(({ id }) => asReplyId(id)));
      }
      const waiting = await tx
        .select({ id: reply.id, ref: reply.requestRef })
        .from(reply)
        .where(waitForText(personId));
      const doubts = await tx.select(MARK).from(seenMail).where(anyDoubt(personId));
      for (const portion of inPortions(withDoubt(waiting, doubts))) {
        const ids = portion.map(({ id }) => id);
        await tx
          .update(reply)
          .set(contentColumns(withoutText(its.texts)))
          .where(and(inArray(reply.id, ids), waitForText(personId)));
      }
      return added;
    }, COMMITTED);
  }

  async listWithoutText(personId: PersonId): Promise<readonly ReplyWithoutText[]> {
    const rows = await this.db
      .select({ id: reply.id, ref: reply.requestRef, place: reply.historyLine })
      .from(reply)
      .where(waitForText(personId))
      .orderBy(reply.requestRef, reply.historyLine);
    return rows.map(({ id, ref, place }) => ({
      id: asReplyId(id),
      ref: asRequestRef(ref),
      place: place ?? 0,
    }));
  }

  async addTexts(personId: PersonId, fetched: FetchedTexts): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const its = await lock(tx, personId);
      if (its === undefined) return false;
      const { done, otherwise, texts, tried } = whatToSave(personId, its.texts, fetched);
      for (const { id, receivedAt, storedAt, content, forOwnerOnly = false } of texts) {
        await tx
          .update(reply)
          .set({ ...contentColumns(content), receivedAt, storedAt, forOwnerOnly })
          .where(and(eq(reply.id, id), waitForText(personId)));
      }
      for (const portion of inPortions(done)) {
        await tx
          .insert(seenMail)
          .values(portion.map((mail) => ({ personId, mail, isDone: true })))
          .onConflictDoUpdate({ target: MAIL, set: { isDone: true } });
      }
      for (const portion of inPortions(tried)) {
        await tx
          .insert(seenMail)
          .values(portion.map((mail) => ({ personId, mail, ...firstTry })))
          .onConflictDoUpdate({ target: MAIL, set: ONE_MORE_TRY });
      }
      const rows = await tx.select(MARK).from(seenMail).where(eq(seenMail.personId, personId));
      if (toAskFor(fetched.all, rows).length === 0) {
        await tx.update(reply).set(contentColumns(otherwise)).where(waitForText(personId));
        await tx.delete(seenMail).where(anyDoubt(personId));
      }
      return true;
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

  async pasteText(
    personId: PersonId,
    id: ReplyId,
    content: ReplyContent,
    storedAt: Date,
    before?: string,
  ): Promise<PasteResult> {
    return this.db.transaction(async (tx) => {
      const its = await lock(tx, personId);
      const [row] = await tx
        .select({ origin: reply.origin, hasText: CONTENT, text: reply.text })
        .from(reply)
        .where(itsReply(personId, id));
      const { columns, result } = whatToPaste(personId, its?.texts, row, content, storedAt, before);
      if (columns !== undefined) {
        await tx.update(reply).set(columns).where(itsReply(personId, id));
      }
      return result;
    }, COMMITTED);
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

  async replyTexts(personId: PersonId): Promise<ReplyTexts | undefined> {
    const [row] = await this.db
      .select({ texts: person.replyTexts })
      .from(person)
      .where(eq(person.id, personId));
    return row === undefined ? undefined : toReplyTexts(personId, row.texts);
  }

  async chooseReplyTexts(
    personId: PersonId,
    replyTexts: ReplyTexts,
    atMost: number,
  ): Promise<ChosenReplyTexts | undefined> {
    return this.db.transaction(async (tx) => {
      const row = await lock(tx, personId);
      if (row === undefined) return undefined;
      const its = and(eq(reply.personId, personId), CONTENT);
      const found = replyTexts === 'nothing' ? await tx.$count(reply, its) : 0;
      if (found > atMost) return { chosen: false, replies: found };
      await tx.update(person).set({ replyTexts }).where(eq(person.id, personId));
      if (found > 0) await tx.update(reply).set(contentColumns('switched-off')).where(its);
      return { chosen: true, before: chosenIn(row.texts), deleted: found };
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

const waitForText = (personId: PersonId): SQL | undefined =>
  and(eq(reply.personId, personId), eq(reply.noContentBecause, 'not-yet'));

const anyDoubt = (personId: PersonId): SQL | undefined =>
  and(eq(seenMail.personId, personId), like(seenMail.mail, ANY_DOUBT));

/** Both have to fit: an id alone may be somebody else's. */
const itsReply = (personId: PersonId, id: ReplyId): SQL | undefined =>
  and(is(reply.id, id), eq(reply.personId, personId));

/** Saves for one person take turns, and the person stays until the end. Undefined when there is none. */
async function lock(
  tx: Transaction,
  personId: PersonId,
): Promise<{ readonly texts: unknown } | undefined> {
  const [its] = await tx
    .select({ texts: person.replyTexts })
    .from(person)
    .where(eq(person.id, personId))
    .for('no key update');
  return its;
}
