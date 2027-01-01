import { asJobId, asRequestRef, isSameText, wordsOf } from '@unlisted/core';
import type {
  HandedOver,
  JobId,
  PastedAnswer,
  PastedAnswerRepository,
  PersonId,
  RequestRef,
} from '@unlisted/core';
import { and, eq, inArray, like, lt, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { PostgresDatabase } from '../postgres.js';
import * as postgresSchema from '../schema/postgres.js';
import * as sqliteSchema from '../schema/sqlite.js';
import { markOf } from './reply-row.js';

const PASTED = 'pasted:';
const ANY_PASTED = `${PASTED}%`;
/**
 * Stands in `seen_mail` for a text that the removal tool was given for this request. Its `tries` are the
 * replies to the request that the tool knew before, and it is done once somebody knows what became of it. It
 * can be no mark of a mail, because those have no colon.
 */
const markFor = (ref: string, text: string): string => `${beginFor(ref)}${markOf(wordsOf(text))}`;
const beginFor = (ref: string): string => `${PASTED}${markOf(ref)}:`;

const OPEN = ['queued', 'running'] as const;
const NO_PERSON = { added: false, because: 'no-such-person' } as const;
const SAME_TEXT = { added: false, because: 'same-text' } as const;

const rowOf = (
  personId: PersonId,
  { jobId, pastedAt, pastedBy, ref, text }: PastedAnswer,
): typeof sqliteSchema.pastedReply.$inferInsert => ({
  ...{ id: jobId, personId, requestRef: ref, pastedBy, pastedAt, text },
});

/** The job that has the same words already, among the texts of a person. */
const jobWith = (
  waiting: readonly { readonly id: unknown; readonly ref: unknown; readonly text: unknown }[],
  { ref, text }: PastedAnswer,
): JobId | undefined => {
  const same = waiting.find(
    (each) => each.ref === ref && typeof each.text === 'string' && isSameText(each.text, text),
  );
  return typeof same?.id === 'string' ? asJobId(same.id) : undefined;
};

/** What is damaged counts as done, so that nothing is given twice. SQLite has a number for a flag. */
const isOpen = (value: unknown): boolean => value === false || value === 0;

const toHandedOver = (
  rows: readonly { readonly mark: unknown; readonly before: unknown; readonly isDone: unknown }[],
  refs: readonly RequestRef[],
): readonly (HandedOver & { readonly ref: RequestRef })[] => {
  const byBegin = new Map(refs.map((ref) => [beginFor(ref), ref]));
  return rows.flatMap(({ before, isDone, mark }) => {
    if (typeof mark !== 'string' || !isOpen(isDone)) return [];
    const ref = byBegin.get(mark.slice(0, mark.lastIndexOf(':') + 1));
    if (ref === undefined) return [];
    const repliesBefore = Number.isSafeInteger(before) ? Math.max(before as number, 0) : 0;
    return [{ mark, ref, repliesBefore }];
  });
};

const toTaken = (row: { readonly text: unknown } | undefined, mark: string, isNew: boolean) => {
  if (typeof row?.text !== 'string') return undefined;
  return isNew ? { text: row.text, mark } : ('same-text' as const);
};

export class SqlitePastedAnswerRepository implements PastedAnswerRepository {
  constructor(
    private readonly db: BetterSQLite3Database<typeof sqliteSchema>,
    /** Takes what was deleted out of the files of the database. It never throws. */
    private readonly takeOutDeleted: () => void,
  ) {}

  add(personId: PersonId, answer: PastedAnswer): ReturnType<PastedAnswerRepository['add']> {
    const { pastedReply, person, seenMail } = sqliteSchema;
    return this.alone((tx) => {
      const its = eq(person.id, personId);
      if (tx.select({ id: person.id }).from(person).where(its).get() === undefined) {
        return NO_PERSON;
      }
      const mark = and(
        eq(seenMail.personId, personId),
        eq(seenMail.mail, markFor(answer.ref, answer.text)),
      );
      const given = tx
        .select({ isDone: sql<unknown>`${seenMail.isDone}` })
        .from(seenMail)
        .where(mark)
        .get();
      if (given !== undefined && !isOpen(given.isDone)) return SAME_TEXT;
      const waiting = tx
        .select({ id: pastedReply.id, ref: pastedReply.requestRef, text: TEXT })
        .from(pastedReply)
        .where(eq(pastedReply.personId, personId))
        .all();
      const same = jobWith(waiting, answer);
      if (same !== undefined) return { ...SAME_TEXT, for: same };
      tx.insert(pastedReply).values(rowOf(personId, answer)).run();
      return { added: true };
    });
  }

  async refFor(personId: PersonId, jobId: JobId): Promise<RequestRef | undefined> {
    const { pastedReply: its } = sqliteSchema;
    const [row] = await this.db
      .select({ ref: its.requestRef })
      .from(its)
      .where(and(eq(its.id, jobId), eq(its.personId, personId)));
    return row && asRequestRef(row.ref);
  }

  async take(
    personId: PersonId,
    jobId: JobId,
    repliesBefore: number,
  ): ReturnType<PastedAnswerRepository['take']> {
    const { pastedReply, seenMail } = sqliteSchema;
    const taken = await this.alone((tx) => {
      const its = and(eq(pastedReply.id, jobId), eq(pastedReply.personId, personId));
      const row = tx
        .select({ ref: pastedReply.requestRef, text: TEXT })
        .from(pastedReply)
        .where(its)
        .get();
      if (row === undefined) return undefined;
      tx.delete(pastedReply).where(its).run();
      if (typeof row.text !== 'string') return undefined;
      const mark = markFor(row.ref, row.text);
      const added = tx
        .insert(seenMail)
        .values({ personId, mail: mark, tries: repliesBefore, isDone: false })
        .onConflictDoNothing()
        .returning({ mail: seenMail.mail })
        .all();
      return toTaken(row, mark, added.length > 0);
    });
    this.takeOutDeleted();
    return taken;
  }

  async listHandedOver(
    personId: PersonId,
    refs: readonly RequestRef[],
  ): ReturnType<PastedAnswerRepository['listHandedOver']> {
    const { seenMail: its } = sqliteSchema;
    const rows = await this.db
      .select({
        mark: sql<unknown>`${its.mail}`,
        before: sql<unknown>`${its.tries}`,
        isDone: sql<unknown>`${its.isDone}`,
      })
      .from(its)
      .where(and(eq(its.personId, personId), like(its.mail, ANY_PASTED)));
    return toHandedOver(rows, refs);
  }

  note(personId: PersonId, mark: string, isRecorded: boolean): Promise<void> {
    const { seenMail } = sqliteSchema;
    const its = and(eq(seenMail.personId, personId), eq(seenMail.mail, mark));
    return this.alone((tx) => {
      if (isRecorded) tx.update(seenMail).set({ isDone: true }).where(its).run();
      else tx.delete(seenMail).where(its).run();
    });
  }

  async remove(personId: PersonId, jobId: JobId): Promise<void> {
    const { pastedReply: its } = sqliteSchema;
    await this.deleting(and(eq(its.id, jobId), eq(its.personId, personId)));
  }

  removeLeft(orphansBefore: Date): Promise<number> {
    const { job, pastedReply: its } = sqliteSchema;
    const jobs = this.db.select({ id: job.id }).from(job);
    return this.deleting(
      and(
        notInArray(
          its.id,
          this.db.select({ id: job.id }).from(job).where(inArray(job.state, OPEN)),
        ),
        or(
          inArray(its.id, jobs),
          lt(its.pastedAt, orphansBefore),
          sql`typeof(${its.pastedAt}) <> 'integer'`,
        ),
      ),
    );
  }

  private async deleting(which: SQL | undefined): Promise<number> {
    const changes = await this.alone(
      (tx) => tx.delete(sqliteSchema.pastedReply).where(which).run().changes,
    );
    if (changes > 0) this.takeOutDeleted();
    return changes;
  }

  /** At once in this process, and no other one writes in between. What is thrown becomes a rejection. */
  private alone<Result>(work: (tx: SqliteTransaction) => Result): Promise<Result> {
    return Promise.resolve().then(() => this.db.transaction(work, { behavior: 'immediate' }));
  }
}

type SqliteTransaction = Parameters<
  Parameters<BetterSQLite3Database<typeof sqliteSchema>['transaction']>[0]
>[0];
/** SQLite stores any type of value in any column, so this one is read as it is. */
const TEXT = sql<unknown>`${sqliteSchema.pastedReply.text}`;
const COMMITTED = { isolationLevel: 'read committed' } as const;

export class PostgresPastedAnswerRepository implements PastedAnswerRepository {
  constructor(private readonly db: PostgresDatabase) {}

  add(personId: PersonId, answer: PastedAnswer): ReturnType<PastedAnswerRepository['add']> {
    const { pastedReply, person, seenMail } = postgresSchema;
    return this.db.transaction(async (tx) => {
      // Two at the same moment take turns, and the person stays until the end.
      const people = await tx
        .select({ id: person.id })
        .from(person)
        .where(eq(person.id, personId))
        .for('no key update');
      if (people.length === 0) return NO_PERSON;
      const mark = markFor(answer.ref, answer.text);
      const [given] = await tx
        .select({ isDone: seenMail.isDone })
        .from(seenMail)
        .where(and(eq(seenMail.personId, personId), eq(seenMail.mail, mark)));
      if (given?.isDone === true) return SAME_TEXT;
      const waiting = await tx
        .select({ id: pastedReply.id, ref: pastedReply.requestRef, text: pastedReply.text })
        .from(pastedReply)
        .where(eq(pastedReply.personId, personId));
      const same = jobWith(waiting, answer);
      if (same !== undefined) return { ...SAME_TEXT, for: same };
      await tx.insert(pastedReply).values(rowOf(personId, answer));
      return { added: true };
    }, COMMITTED);
  }

  async refFor(personId: PersonId, jobId: JobId): Promise<RequestRef | undefined> {
    const { pastedReply: its } = postgresSchema;
    const [row] = await this.db
      .select({ ref: its.requestRef })
      .from(its)
      .where(and(eq(its.id, jobId), eq(its.personId, personId)));
    return row && asRequestRef(row.ref);
  }

  take(
    personId: PersonId,
    jobId: JobId,
    repliesBefore: number,
  ): ReturnType<PastedAnswerRepository['take']> {
    const { pastedReply, seenMail } = postgresSchema;
    return this.db.transaction(async (tx) => {
      // Only one gets the row that it deletes.
      const [row] = await tx
        .delete(pastedReply)
        .where(and(eq(pastedReply.id, jobId), eq(pastedReply.personId, personId)))
        .returning({ ref: pastedReply.requestRef, text: pastedReply.text });
      if (row === undefined) return undefined;
      const mark = markFor(row.ref, row.text);
      const added = await tx
        .insert(seenMail)
        .values({ personId, mail: mark, tries: repliesBefore, isDone: false })
        .onConflictDoNothing()
        .returning({ mail: seenMail.mail });
      return toTaken(row, mark, added.length > 0);
    }, COMMITTED);
  }

  async listHandedOver(
    personId: PersonId,
    refs: readonly RequestRef[],
  ): ReturnType<PastedAnswerRepository['listHandedOver']> {
    const { seenMail: its } = postgresSchema;
    const rows = await this.db
      .select({ mark: its.mail, before: its.tries, isDone: its.isDone })
      .from(its)
      .where(and(eq(its.personId, personId), like(its.mail, ANY_PASTED)));
    return toHandedOver(rows, refs);
  }

  async note(personId: PersonId, mark: string, isRecorded: boolean): Promise<void> {
    const { seenMail } = postgresSchema;
    const its = and(eq(seenMail.personId, personId), eq(seenMail.mail, mark));
    await (isRecorded
      ? this.db.update(seenMail).set({ isDone: true }).where(its)
      : this.db.delete(seenMail).where(its));
  }

  async remove(personId: PersonId, jobId: JobId): Promise<void> {
    const { pastedReply: its } = postgresSchema;
    await this.db.delete(its).where(and(eq(its.id, jobId), eq(its.personId, personId)));
  }

  async removeLeft(orphansBefore: Date): Promise<number> {
    const { job, pastedReply: its } = postgresSchema;
    const open = this.db.select({ id: job.id }).from(job).where(inArray(job.state, OPEN));
    const all = this.db.select({ id: job.id }).from(job);
    const rows = await this.db
      .delete(its)
      .where(
        and(notInArray(its.id, open), or(inArray(its.id, all), lt(its.pastedAt, orphansBefore))),
      )
      .returning({ id: its.id });
    return rows.length;
  }
}
