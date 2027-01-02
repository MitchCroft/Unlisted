import {
  DAY_MS,
  FEWEST_KEPT_FOR_DAYS,
  FIRST_LETTERS,
  MOST_KEPT_FOR_DAYS,
  MOST_TRIES,
  NOTED_BEFORE_DAYS,
  asReplyId,
  asRequestRef,
  olderThan,
} from '@unlisted/core';
import type {
  ChosenKeptFor,
  ChosenReplyTexts,
  FetchedTexts,
  KeptFor,
  PasteResult,
  PersonId,
  ReadInLook,
  RemovedOld,
  Reply,
  ReplyContent,
  ReplyId,
  ReplyList,
  ReplyRepository,
  ReplyTexts,
  ReplyWithoutText,
  RequestRef,
  SeenMail,
} from '@unlisted/core';
import {
  and,
  count,
  eq,
  gte,
  inArray,
  isNotNull,
  like,
  lt,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { inPortions } from '../requests/request-row.js';
import * as schema from '../schema/sqlite.js';
import {
  ANY_DOUBT,
  HIGHEST_NUMBER,
  damagedIn,
  chosenIn,
  contentColumns,
  firstTry,
  keptForColumn,
  keptForIn,
  marksOf,
  doubtRows,
  marksToKeep,
  notDone,
  replyRows,
  stepFor,
  toAskFor,
  toKeptFor,
  toList,
  toReply,
  toReplyTexts,
  whatToPaste,
  whatToSave,
  toDoubts,
  withDoubt,
  withoutText,
  type SummaryValues,
} from './reply-row.js';

const { person, reply, requestDoubt, seenMail } = schema;

/**
 * SQLite stores any type of value in any column, and Drizzle then fails for the whole query. So the
 * columns are read as they are, and `reply-row.ts` checks each row by itself.
 */
const asStored = (column: Column): SQL => sql<unknown>`${column}`;

const CONTENT = sql`(${reply.sender} is not null or ${reply.subject} is not null or ${reply.text} is not null)`;
const SUMMARY = {
  id: asStored(reply.id),
  requestRef: asStored(reply.requestRef),
  receivedAt: asStored(reply.receivedAt),
  class: asStored(reply.class),
  readAt: asStored(reply.readAt),
  noContentBecause: asStored(reply.noContentBecause),
  origin: asStored(reply.origin),
  forOwnerOnly: asStored(reply.forOwnerOnly),
  meaning: asStored(reply.meaning),
  meaningBy: asStored(reply.meaningBy),
  meaningAt: asStored(reply.meaningAt),
  meaningChecksum: asStored(reply.meaningChecksum),
  // Does not read the text itself.
  hasAll: sql<unknown>`(${reply.sender} is not null and ${reply.subject} is not null and ${reply.text} is not null)`,
};
const WHOLE = {
  ...SUMMARY,
  sender: asStored(reply.sender),
  subject: asStored(reply.subject),
  text: asStored(reply.text),
  isCut: asStored(reply.isCut),
  hasAttachments: asStored(reply.hasAttachments),
};
const MARK = {
  mail: asStored(seenMail.mail),
  tries: asStored(seenMail.tries),
  isDone: asStored(seenMail.isDone),
};
const MAIL = [seenMail.personId, seenMail.mail];
/** In the order of its index. */
const LINE = [reply.personId, reply.requestRef, reply.historyLine, reply.lineHash];
const ONE_MORE_TRY = {
  tries: sql`${seenMail.tries} + 1`,
  isDone: sql`${seenMail.isDone} or ${seenMail.tries} + 1 >= ${MOST_TRIES}`,
};
const CHOICE = { texts: asStored(person.replyTexts) };
const KEPT_FOR = asStored(person.replyTextsKeptFor);
/** SQLite's own number of a row. Nothing that is stored can damage it. */
const ROWID = sql<number>`${reply}.rowid`;

export class SqliteReplyRepository implements ReplyRepository {
  constructor(
    private readonly db: Database,
    /** Takes what was deleted out of the files of the database. It never throws. */
    private readonly takeOutDeleted: () => void,
  ) {}

  notLookedAt(personId: PersonId, mailIds: readonly string[]): Promise<readonly string[]> {
    return answered(() => {
      const rows = this.db.select(MARK).from(seenMail).where(eq(seenMail.personId, personId)).all();
      return toAskFor(
        mailIds,
        rows.map((row) => ({ ...row, isDone: toFlag(row.isDone) })),
      );
    });
  }

  add(
    personId: PersonId,
    mails: readonly SeenMail[],
    read?: ReadInLook,
  ): Promise<readonly ReplyId[] | undefined> {
    return this.alone((tx) => {
      const its = tx.select(CHOICE).from(person).where(eq(person.id, personId)).get();
      if (its === undefined) return undefined;
      const newMarks = inPortions(marksOf(mails)).flatMap((marks) =>
        tx
          .insert(seenMail)
          .values(marks.map((mail) => ({ personId, mail })))
          .onConflictDoNothing()
          .returning({ mail: seenMail.mail })
          .all(),
      );
      for (const marks of inPortions(marksToKeep(read))) {
        tx.insert(seenMail)
          .values(marks.map((mail) => ({ personId, mail, ...notDone })))
          .onConflictDoNothing()
          .run();
      }
      for (const rows of inPortions(doubtRows(personId, read))) {
        tx.insert(requestDoubt).values(rows).onConflictDoNothing().run();
      }
      const last = tx
        .select({ number: sql<number | null>`max(${reply.number})` })
        .from(reply)
        // A text in its place counts as higher than any number, so it is left out as well.
        .where(and(eq(reply.personId, personId), lt(reply.number, HIGHEST_NUMBER)))
        .get();
      const rows = replyRows(
        personId,
        mails,
        newMarks.map(({ mail }) => mail),
        last?.number ?? 0,
        its.texts,
      );
      const added = inPortions(rows).flatMap((portion) =>
        tx
          .insert(reply)
          .values(portion)
          .onConflictDoNothing({ target: LINE })
          .returning({ id: reply.id })
          .all()
          .map(({ id }) => asReplyId(id)),
      );
      const waiting = tx
        .select({ id: reply.id, ref: reply.requestRef })
        .from(reply)
        .where(waitForText(personId))
        .all();
      const doubts = tx.select(MARK).from(seenMail).where(anyDoubt(personId)).all();
      for (const portion of inPortions(withDoubt(waiting, doubts))) {
        const ids = portion.map(({ id }) => id);
        tx.update(reply)
          .set(contentColumns(withoutText(its.texts)))
          .where(and(inArray(reply.id, ids), waitForText(personId)))
          .run();
      }
      return added;
    });
  }

  listDoubts(personId: PersonId): Promise<ReadonlyMap<RequestRef, Date>> {
    return answered(() =>
      toDoubts(
        this.db
          .select({ requestRef: requestDoubt.requestRef, since: sql`${requestDoubt.since}` })
          .from(requestDoubt)
          .where(eq(requestDoubt.personId, personId))
          .all(),
      ),
    );
  }

  listWithoutText(personId: PersonId): Promise<readonly ReplyWithoutText[]> {
    return answered(() =>
      this.db
        .select({ id: reply.id, ref: reply.requestRef, place: reply.historyLine })
        .from(reply)
        .where(waitForText(personId))
        .orderBy(reply.requestRef, reply.historyLine)
        .all()
        .map(({ id, ref, place }) => ({
          id: asReplyId(id),
          ref: asRequestRef(ref),
          place: place ?? 0,
        })),
    );
  }

  addTexts(personId: PersonId, fetched: FetchedTexts): Promise<boolean> {
    return this.alone((tx) => {
      const its = tx.select(CHOICE).from(person).where(eq(person.id, personId)).get();
      if (its === undefined) return false;
      const { done, otherwise, texts, tried } = whatToSave(personId, its.texts, fetched);
      for (const { id, receivedAt, storedAt, content, forOwnerOnly = false } of texts) {
        tx.update(reply)
          .set({ ...contentColumns(content), receivedAt, storedAt, forOwnerOnly })
          .where(and(eq(reply.id, id), waitForText(personId)))
          .run();
      }
      for (const portion of inPortions(done)) {
        tx.insert(seenMail)
          .values(portion.map((mail) => ({ personId, mail, isDone: true })))
          .onConflictDoUpdate({ target: MAIL, set: { isDone: true } })
          .run();
      }
      for (const portion of inPortions(tried)) {
        tx.insert(seenMail)
          .values(portion.map((mail) => ({ personId, mail, ...firstTry })))
          .onConflictDoUpdate({ target: MAIL, set: ONE_MORE_TRY })
          .run();
      }
      const rows = tx.select(MARK).from(seenMail).where(eq(seenMail.personId, personId)).all();
      const left = toAskFor(
        fetched.all,
        rows.map((row) => ({ ...row, isDone: toFlag(row.isDone) })),
      );
      if (left.length === 0) {
        tx.update(reply).set(contentColumns(otherwise)).where(waitForText(personId)).run();
        tx.delete(seenMail).where(anyDoubt(personId)).run();
      }
      return true;
    });
  }

  list(personId: PersonId, ref?: RequestRef): Promise<ReplyList> {
    return answered(() =>
      toList(
        personId,
        this.db
          .select(SUMMARY)
          .from(reply)
          .where(
            and(
              eq(reply.personId, personId),
              ref === undefined ? undefined : eq(reply.requestRef, ref),
            ),
          )
          .orderBy(reply.receivedAt, reply.number, reply.id)
          .all()
          .map(typed),
      ),
    );
  }

  find(personId: PersonId, id: ReplyId): Promise<Reply | undefined> {
    return answered(() => {
      const row = this.db.select(WHOLE).from(reply).where(itsReply(personId, id)).get();
      if (row === undefined) return undefined;
      const { isCut, hasAttachments } = row;
      return toReply(personId, {
        ...typed(row),
        isCut: toFlag(isCut),
        hasAttachments: toFlag(hasAttachments),
      });
    });
  }

  pasteText(
    personId: PersonId,
    id: ReplyId,
    content: ReplyContent,
    storedAt: Date,
    before?: string,
  ): Promise<PasteResult> {
    return this.deleting((tx) => {
      const its = tx.select(CHOICE).from(person).where(eq(person.id, personId)).get();
      const row = tx
        .select({ origin: SUMMARY.origin, hasText: CONTENT, text: asStored(reply.text) })
        .from(reply)
        .where(itsReply(personId, id))
        .get();
      const { columns, result } = whatToPaste(personId, its?.texts, row, content, storedAt, before);
      if (columns !== undefined) {
        tx.update(reply).set(columns).where(itsReply(personId, id)).run();
      }
      // The words from before are gone when there were some.
      return { result, deleted: columns !== undefined && row?.hasText ? 1 : 0 };
    });
  }

  markRead(personId: PersonId, id: ReplyId, readAt: Date): Promise<boolean> {
    return this.alone((tx) => {
      const { changes } = tx
        .update(reply)
        .set({ readAt: sql`coalesce(${reply.readAt}, ${sql.param(readAt, reply.readAt)})` })
        .where(itsReply(personId, id))
        .run();
      return changes > 0;
    });
  }

  replyTexts(personId: PersonId): Promise<ReplyTexts | undefined> {
    return answered(() => {
      const row = this.db.select(CHOICE).from(person).where(eq(person.id, personId)).get();
      return row === undefined ? undefined : toReplyTexts(personId, row.texts);
    });
  }

  chooseReplyTexts(
    personId: PersonId,
    replyTexts: ReplyTexts,
    atMost: number,
  ): Promise<ChosenReplyTexts | undefined> {
    return this.deleting((tx): Deletion<ChosenReplyTexts | undefined> => {
      const row = tx.select(CHOICE).from(person).where(eq(person.id, personId)).get();
      if (row === undefined) return { result: undefined, deleted: 0 };
      const its = and(eq(reply.personId, personId), CONTENT);
      const found =
        replyTexts === 'nothing'
          ? (tx.select({ replies: count() }).from(reply).where(its).get()?.replies ?? 0)
          : 0;
      if (found > atMost) return { result: { chosen: false, replies: found }, deleted: 0 };
      tx.update(person).set({ replyTexts }).where(eq(person.id, personId)).run();
      if (found > 0) tx.update(reply).set(contentColumns('switched-off')).where(its).run();
      const before = chosenIn(row.texts);
      return { result: { chosen: true, before, deleted: found }, deleted: found };
    });
  }

  keptFor(personId: PersonId): Promise<KeptFor | undefined> {
    return answered(() => {
      const row = this.db
        .select({ keptFor: KEPT_FOR })
        .from(person)
        .where(eq(person.id, personId))
        .get();
      return row === undefined ? undefined : toKeptFor(personId, row.keptFor);
    });
  }

  chooseKeptFor(
    personId: PersonId,
    keptFor: KeptFor,
    now: Date,
    atMost: number,
  ): Promise<ChosenKeptFor | undefined> {
    return this.alone((tx): ChosenKeptFor | undefined => {
      const row = tx
        .select({ keptFor: KEPT_FOR })
        .from(person)
        .where(eq(person.id, personId))
        .get();
      if (row === undefined) return undefined;
      const before = keptForIn(row.keptFor);
      const theirs = eq(reply.personId, personId);
      const old = and(theirs, CONTENT, isOlderThan(keptFor, now));
      const found = tx.select({ replies: count() }).from(reply).where(old).get()?.replies ?? 0;
      if (before === keptFor) return { chosen: true, before, old: found };
      if (found > atMost) return { chosen: false, replies: found };
      tx.update(person)
        .set({ replyTextsKeptFor: keptForColumn(keptFor) })
        .where(eq(person.id, personId))
        .run();
      // What was noted for another time says nothing about this one, and one look alone would be enough.
      tx.update(reply)
        .set({ oldNotedAt: null })
        .where(and(theirs, isNotNull(reply.oldNotedAt)))
        .run();
      if (found > 0) tx.update(reply).set({ oldNotedAt: now }).where(old).run();
      return { chosen: true, before, old: found };
    });
  }

  removeOld(now: Date): Promise<RemovedOld> {
    return this.deleting((tx) => {
      const { storedAt, oldNotedAt } = reply;
      const damaged = damagedIn(tx.select({ id: person.id, keptFor: KEPT_FOR }).from(person).all());
      const rows = tx
        .select({
          row: ROWID,
          storedAt: asStored(storedAt),
          oldNotedAt: asStored(oldNotedAt),
          keptFor: KEPT_FOR,
        })
        .from(reply)
        .innerJoin(person, eq(reply.personId, person.id))
        .where(
          and(
            CONTENT,
            or(
              isNearlyOver(now),
              lt(storedAt, FIRST_LETTERS),
              isNotNull(oldNotedAt),
              sql`typeof(${storedAt}) <> 'integer'`,
            ),
          ),
        )
        .all()
        .map(({ row, keptFor, ...its }) => ({
          row,
          step: stepFor(
            { storedAt: toTime(its.storedAt), oldNotedAt: toTime(its.oldNotedAt), keptFor },
            now,
          ),
        }));
      const set = (step: ReturnType<typeof stepFor>, values: Changes): number => {
        const its = rows.filter((each) => each.step === step).map(({ row }) => row);
        for (const portion of inPortions(its)) {
          tx.update(reply).set(values).where(inArray(ROWID, portion)).run();
        }
        return its.length;
      };
      set('note', { oldNotedAt: now });
      set('forget-note', { oldNotedAt: null });
      set('start-again', { storedAt: now, oldNotedAt: null });
      const deleted = set('delete', contentColumns('too-old'));
      return { result: { replies: deleted, damaged }, deleted };
    });
  }

  /** While `work` goes on, no other process can write, so what it has read stays true. */
  private alone<Result>(work: (tx: Transaction) => Result): Promise<Result> {
    return answered(() => this.db.transaction(work, { behavior: 'immediate' }));
  }

  /** As `alone`, for work that deletes texts. Once that is saved, they leave the files too. */
  private deleting<Result>(work: (tx: Transaction) => Deletion<Result>): Promise<Result> {
    return answered(() => {
      const { result, deleted } = this.db.transaction(work, { behavior: 'immediate' });
      if (deleted > 0) this.takeOutDeleted();
      return result;
    });
  }
}

type Database = BetterSQLite3Database<typeof schema>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
interface Deletion<Result> {
  readonly result: Result;
  /** How many texts are gone. */
  readonly deleted: number;
}
type Changes = Partial<typeof reply.$inferInsert>;

/** The driver answers at once. What it throws in here becomes a rejection. */
const answered = <Result>(work: () => Result): Promise<Result> =>
  new Promise((resolve) => {
    resolve(work());
  });

/** Both have to fit: an id alone may be somebody else's. */
const itsReply = (personId: PersonId, id: ReplyId): SQL | undefined =>
  and(eq(reply.id, id), eq(reply.personId, personId));

/**
 * Compared row by row, because each person can have a time of their own. What is damaged is no number from 7 to
 * 36,500, so it never counts here.
 */
const isNearlyOver = (now: Date): SQL => sql`${reply.storedAt} < case
  when ${person.replyTextsKeptFor} between ${FEWEST_KEPT_FOR_DAYS} and ${MOST_KEPT_FOR_DAYS}
  then ${now.getTime()} - (${person.replyTextsKeptFor} - ${NOTED_BEFORE_DAYS}) * ${DAY_MS} end`;

/** A time that is no number is larger than every number here, so that one is not among them. */
const isOlderThan = (keptFor: KeptFor, now: Date): SQL | undefined => {
  if (keptFor === 'until-deleted') return sql`false`;
  const { from, before } = olderThan(keptFor, now);
  return and(gte(reply.storedAt, from), lt(reply.storedAt, before));
};

const waitForText = (personId: PersonId): SQL | undefined =>
  and(eq(reply.personId, personId), eq(reply.noContentBecause, 'not-yet'));

const anyDoubt = (personId: PersonId): SQL | undefined =>
  and(eq(seenMail.personId, personId), like(seenMail.mail, ANY_DOUBT));

const toTime = (value: unknown): unknown => (typeof value === 'number' ? new Date(value) : value);
const toFlag = (value: unknown): unknown => (value === 0 || value === 1 ? value === 1 : value);

const typed = <Row extends SummaryValues>(row: Row): Row => ({
  ...row,
  receivedAt: toTime(row.receivedAt),
  readAt: toTime(row.readAt),
  meaningAt: toTime(row.meaningAt),
  hasAll: toFlag(row.hasAll),
  forOwnerOnly: toFlag(row.forOwnerOnly),
});
