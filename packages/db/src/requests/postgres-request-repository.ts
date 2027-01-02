import { asPersonId, asRequestRef } from '@unlisted/core';
import type {
  KeptBack,
  KeptLetter,
  News,
  PersonId,
  RecordMark,
  RequestChanges,
  RequestList,
  RequestRef,
  RequestRepository,
  RequestWithLetters,
  StoredMark,
  StoredRequests,
  UntoldNews,
  WaitingLetter,
} from '@unlisted/core';
import { and, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import { toRow } from '../audit/audit-row.js';
import { NOTHING_SAID, type RawAnswerRow } from '../replies/meaning-row.js';
import * as schema from '../schema/postgres.js';
import { keptBackRow, meaningsToForget, rowsWithout, toKeptBack } from './kept-back-row.js';
import { newsRow, toUntoldNews } from './news-row.js';
import {
  HIGHEST_VERSION,
  NO_MODEL,
  everyWaiting,
  inPortions,
  isSameMark,
  letterRows,
  markText,
  marked,
  markedIn,
  numbersAfter,
  readKept,
  readNote,
  readRequest,
  readSaved,
  readSummary,
  readWaiting,
  requestRow,
  toList,
  toModel,
  toRequestWithLetters,
  toStored,
  withoutTime,
  type ModelRow,
  type StoredLetterRow,
} from './request-row.js';

const {
  auditEvent,
  complaintPutAway,
  letter,
  person,
  readModel,
  reminderKeptBack,
  reply,
  requestNotCovered,
  requestView,
  untoldNews,
} = schema;

const { personId: _ofPerson, nextAction: _unused, ...DETAILS } = getTableColumns(requestView);
const {
  log: _log,
  lastLetterId: _lastId,
  theirRef: _theirs,
  bouncedTo: _bounced,
  formText: _form,
  notSent: _notSent,
  checksum: _checksum,
  ...SUMMARY
} = DETAILS;
const { personId: _sentFor, number: _number, ...LETTER } = getTableColumns(letter);
const { recipient: _to, subject: _subject, text: _text, brokerName: _name, ...NOTE } = LETTER;

const VERSION = sql<string>`${readModel.version}::text`;
/** Always another one, whatever a damaged one is. */
const NEXT_VERSION = sql<number>`case
  when ${readModel.version} between 1 and ${sql.raw(String(HIGHEST_VERSION))}
  then ${readModel.version} + 1 else 1 end`;

const ANOTHER_LIST = sql<string>`gen_random_uuid()::text`;
/** As it is, or the first one. */
const SAME_LIST = sql`case when ${readModel.lettersVersion} = '' then ${ANOTHER_LIST}
  else ${readModel.lettersVersion} end`;

/** Every statement of a read sees what was there when it began, whatever others save meanwhile. */
export const AT_ONCE = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
/**
 * Each statement sees what was committed before it, whatever the server's own setting is. A save relies
 * on this after it waited for the lock.
 */
export const COMMITTED = { isolationLevel: 'read committed' } as const;

export class PostgresRequestRepository implements RequestRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async list(personId: PersonId): Promise<RequestList> {
    return this.db.transaction(async (tx) => {
      const model = await modelOf(tx, personId);
      const rows = await tx
        .select(SUMMARY)
        .from(requestView)
        .where(eq(requestView.personId, personId))
        .orderBy(requestView.requestRef);
      const waiting = await tx
        .select(NOTE)
        .from(letter)
        .where(and(eq(letter.personId, personId), eq(letter.status, 'waiting')))
        .orderBy(letter.number);
      const list = toList(model, rows.map(readSummary), waiting.map(readNote));
      return markedIn(list, await notCoveredOf(tx, personId));
    }, AT_ONCE);
  }

  async find(personId: PersonId, ref: RequestRef): Promise<RequestWithLetters | undefined> {
    return this.db.transaction(async (tx) => {
      const [request] = await requestsOf(tx, personId, ref);
      if (request === undefined) return undefined;
      const waiting = await lettersOf(tx, personId, 'waiting', ref);
      const sent = await lettersOf(tx, personId, 'sent', ref);
      const found = toRequestWithLetters(
        personId,
        readRequest(request),
        waiting.map(readWaiting),
        sent.map(readKept),
      );
      return { ...found, request: marked(found.request, await notCoveredOf(tx, personId)) };
    }, AT_ONCE);
  }

  async listWaiting(personId: PersonId): Promise<readonly WaitingLetter[]> {
    const rows = await lettersOf(this.db, personId, 'waiting');
    return everyWaiting(personId, rows.map(readWaiting));
  }

  async load(personId: PersonId): Promise<StoredRequests | undefined> {
    return this.db.transaction(async (tx) => {
      const [there] = await tx
        .select({ id: person.id })
        .from(person)
        .where(eq(person.id, personId));
      if (there === undefined) return undefined;
      const model = await modelOf(tx, personId);
      const requests = await requestsOf(tx, personId);
      const waiting = await lettersOf(tx, personId, 'waiting');
      const sent = await lettersOf(tx, personId, 'sent');
      return toStored(
        model,
        requests.map(readSaved),
        waiting.map(readWaiting),
        sent.map(readKept),
        await notCoveredOf(tx, personId),
      );
    }, AT_ONCE);
  }

  async saveNotCovered(personId: PersonId, refs: readonly RequestRef[]): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (!(await lock(tx, personId))) return false;
      await tx.delete(requestNotCovered).where(eq(requestNotCovered.personId, personId));
      for (const those of inPortions([...new Set(refs)])) {
        const rows = those.map((requestRef) => ({ personId, requestRef }));
        await tx.insert(requestNotCovered).values(rows);
      }
      return true;
    }, COMMITTED);
  }

  async save(
    personId: PersonId,
    basedOn: string,
    {
      readAt,
      readFrom,
      changed,
      removed,
      waiting,
      sent,
      news,
      isOtherCopy = false,
    }: RequestChanges,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (!(await lock(tx, personId))) return false;
      if ((await modelOf(tx, personId)).version !== basedOn) return false;

      const its = eq(requestView.personId, personId);
      if (removed === 'all') await tx.delete(requestView).where(its);
      const gone = [...(removed === 'all' ? [] : removed), ...changed.map(({ ref }) => ref)];
      for (const refs of inPortions(gone)) {
        await tx.delete(requestView).where(and(its, inArray(requestView.requestRef, refs)));
      }
      for (const requests of inPortions(changed)) {
        const rows = requests.map((request) => requestRow(personId, request));
        await tx.insert(requestView).values(rows);
      }
      if (waiting !== undefined) {
        await tx
          .delete(letter)
          .where(and(eq(letter.personId, personId), eq(letter.status, 'waiting')));
        await addLetters(tx, letterRows(personId, 'waiting', waiting));
      }
      await keep(tx, personId, sent);
      const model = { readAt, readFrom: readFrom ?? null };
      await tx
        .insert(readModel)
        .values({ personId, version: 1, ...model, lettersVersion: ANOTHER_LIST })
        .onConflictDoUpdate({
          target: readModel.personId,
          set: {
            version: NEXT_VERSION,
            ...model,
            lettersVersion: waiting === undefined && !isOtherCopy ? SAME_LIST : ANOTHER_LIST,
          },
        });
      if (news !== undefined) await tx.insert(untoldNews).values(newsRow(personId, news));
      return true;
    }, COMMITTED);
  }

  async replaceMark(
    personId: PersonId,
    was: StoredMark,
    now: RecordMark,
    audited?: Parameters<RequestRepository['replaceMark']>[3],
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (!(await lock(tx, personId))) return false;
      if (!isSameMark((await modelOf(tx, personId)).mark, was)) return false;
      const fingerprint = markText(now);
      await tx
        .insert(readModel)
        .values({ personId, version: 1, fingerprint })
        .onConflictDoUpdate({ target: readModel.personId, set: { fingerprint } });
      if (audited !== undefined) {
        await tx.insert(schema.auditEvent).values(toRow(audited.entry, audited.at));
      }
      return true;
    }, COMMITTED);
  }

  async addSent(personId: PersonId, letters: readonly KeptLetter[]): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (!(await lock(tx, personId))) return false;
      await keep(tx, personId, letters);
      await giveOtherVersions(tx, personId);
      return true;
    }, COMMITTED);
  }

  async listBehind(): Promise<readonly PersonId[]> {
    const { fingerprint, personId, readFrom } = readModel;
    const rows = await this.db
      .select({ personId })
      .from(readModel)
      .where(
        sql`${fingerprint} like 'left:%' and ${fingerprint} is distinct from 'left:' || ${readFrom}`,
      )
      .orderBy(personId);
    return rows.map((row) => asPersonId(row.personId));
  }

  async addNews(personId: PersonId, news: News): Promise<boolean> {
    const row = newsRow(personId, news);
    return this.db.transaction(async (tx) => {
      if (!(await lock(tx, personId))) return false;
      await tx.insert(untoldNews).values(row);
      return true;
    }, COMMITTED);
  }

  async listNews(personId?: PersonId): Promise<readonly UntoldNews[]> {
    const rows = await this.db
      .select()
      .from(untoldNews)
      .where(personId === undefined ? undefined : eq(untoldNews.personId, personId))
      .orderBy(untoldNews.id);
    return rows.map(toUntoldNews);
  }

  async removeNews(ids: readonly number[]): Promise<void> {
    for (const portion of inPortions(ids)) {
      await this.db.delete(untoldNews).where(inArray(untoldNews.id, portion));
    }
  }

  async isAnyWithoutTime(personId: PersonId): Promise<boolean> {
    const rows = await this.db
      .select({ number: letter.number })
      .from(letter)
      .where(withoutTime(letter, personId))
      .limit(1);
    return rows.length > 0;
  }

  async listPutAway(personId: PersonId): Promise<ReadonlyMap<RequestRef, string>> {
    const rows = await this.db
      .select()
      .from(complaintPutAway)
      .where(eq(complaintPutAway.personId, personId));
    return new Map(rows.map(({ requestRef, about }) => [asRequestRef(requestRef), about]));
  }

  async putAway(personId: PersonId, ref: RequestRef, about: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (!(await lock(tx, personId))) return false;
      await tx
        .insert(complaintPutAway)
        .values({ personId, requestRef: ref, about })
        .onConflictDoUpdate({
          target: [complaintPutAway.personId, complaintPutAway.requestRef],
          set: { about },
        });
      return true;
    }, COMMITTED);
  }

  async bringBack(personId: PersonId, ref: RequestRef): Promise<void> {
    const { personId: of, requestRef } = complaintPutAway;
    await this.db.delete(complaintPutAway).where(and(eq(of, personId), eq(requestRef, ref)));
  }

  async listKeptBack(personId: PersonId): Promise<KeptBack> {
    return this.db.transaction(
      async (tx) =>
        toKeptBack(personId, await keptBackOf(tx, personId), await answerRowsOf(tx, personId)),
      AT_ONCE,
    );
  }

  async letReminderGo(
    personId: PersonId,
    ref: RequestRef,
    others: readonly RequestRef[],
    { at, entry }: Parameters<RequestRepository['letReminderGo']>[3],
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (!(await lock(tx, personId))) return false;
      const answers = await answerRowsOf(tx, personId);
      const rows = await keptBackOf(tx, personId);
      const left = rowsWithout(personId, rows, ref, others, at, answers);
      if (left === undefined) return false;
      for (const id of meaningsToForget(personId, answers, ref)) {
        await tx
          .update(reply)
          .set(NOTHING_SAID)
          .where(and(eq(reply.personId, personId), eq(reply.id, id)));
      }
      await tx.delete(reminderKeptBack).where(eq(reminderKeptBack.personId, personId));
      for (const rows of inPortions(left)) await tx.insert(reminderKeptBack).values(rows);
      await tx.insert(auditEvent).values(toRow(entry, at));
      return true;
    }, COMMITTED);
  }
}

const notCoveredOf = async (db: Reader, personId: PersonId): Promise<ReadonlySet<RequestRef>> => {
  const { personId: of, requestRef } = requestNotCovered;
  const rows = await db.select({ requestRef }).from(requestNotCovered).where(eq(of, personId));
  return new Set(rows.map((row) => asRequestRef(row.requestRef)));
};

const keptBackOf = (db: Reader, personId: PersonId) =>
  db.select().from(reminderKeptBack).where(eq(reminderKeptBack.personId, personId));

/** What is known of each answer of a company, without its text. */
export const answerRowsOf = (
  db: Reader,
  personId: PersonId,
  ref?: RequestRef,
): Promise<RawAnswerRow[]> =>
  db
    .select({
      id: reply.id,
      requestRef: reply.requestRef,
      number: reply.number,
      class: reply.class,
      meaning: reply.meaning,
      meaningBy: reply.meaningBy,
      meaningAt: reply.meaningAt,
      meaningChecksum: reply.meaningChecksum,
    })
    .from(reply)
    .where(
      and(eq(reply.personId, personId), ref === undefined ? undefined : eq(reply.requestRef, ref)),
    )
    .execute();

/** From now on no reminder goes to the companies of these requests. */
export async function keepRemindersBack(
  tx: Transaction,
  personId: PersonId,
  refs: readonly string[],
  since: Date,
): Promise<void> {
  for (const ref of refs) {
    const row = keptBackRow(personId, ref, 'left-out', since);
    await tx.insert(reminderKeptBack).values(row).onConflictDoNothing();
  }
}

export type Transaction = Parameters<Parameters<PostgresDatabase['transaction']>[0]>[0];
type Reader = Pick<PostgresDatabase, 'select'>;

/** Saves for one person take turns, and the person stays until the end. False when there is none. */
export async function lock(tx: Transaction, personId: PersonId): Promise<boolean> {
  const there = await tx
    .select({ id: person.id })
    .from(person)
    .where(eq(person.id, personId))
    .for('no key update');
  return there.length > 0;
}

export async function modelOf(db: Reader, personId: PersonId): Promise<ModelRow> {
  const { readAt, fingerprint, lettersVersion, readFrom } = readModel;
  const [row] = await db
    .select({ version: VERSION, lettersVersion, readAt, fingerprint, readFrom })
    .from(readModel)
    .where(eq(readModel.personId, personId));
  return row === undefined ? NO_MODEL : toModel(row, row.readAt, row.fingerprint, row.readFrom);
}

const requestsOf = (
  db: Reader,
  personId: PersonId,
  ref?: RequestRef,
): Promise<Parameters<typeof readRequest>[0][]> =>
  db
    .select(DETAILS)
    .from(requestView)
    .where(
      and(
        eq(requestView.personId, personId),
        ref === undefined ? undefined : eq(requestView.requestRef, ref),
      ),
    )
    .orderBy(requestView.requestRef)
    .execute();

const lettersOf = (
  db: Reader,
  personId: PersonId,
  status: 'waiting' | 'sent',
  ref?: RequestRef,
): Promise<StoredLetterRow[]> =>
  db
    .select(LETTER)
    .from(letter)
    .where(
      and(
        eq(letter.personId, personId),
        eq(letter.status, status),
        ref === undefined ? undefined : eq(letter.requestRef, ref),
      ),
    )
    .orderBy(letter.number)
    .execute();

/** For everything that changes the letters without a look at upstream's record. */
export async function giveOtherVersions(tx: Transaction, personId: PersonId): Promise<void> {
  const lettersVersion = ANOTHER_LIST;
  await tx
    .insert(readModel)
    .values({ personId, version: 1, lettersVersion })
    .onConflictDoUpdate({
      target: readModel.personId,
      set: { version: NEXT_VERSION, lettersVersion },
    });
}

/** For a change that is not about the letters that wait, so that what was approved of them still counts. */
export async function giveOtherVersion(tx: Transaction, personId: PersonId): Promise<void> {
  await tx
    .insert(readModel)
    .values({ personId, version: 1, lettersVersion: ANOTHER_LIST })
    .onConflictDoUpdate({
      target: readModel.personId,
      set: { version: NEXT_VERSION, lettersVersion: SAME_LIST },
    });
}

export async function keep(
  tx: Transaction,
  personId: PersonId,
  letters: readonly KeptLetter[],
): Promise<void> {
  if (letters.length === 0) return;
  const there = await tx
    .select({ number: letter.number })
    .from(letter)
    .where(and(eq(letter.personId, personId), eq(letter.status, 'sent')));
  const numbers = numbersAfter(
    there.map(({ number }) => number),
    letters.length,
  );
  await addLetters(tx, letterRows(personId, 'sent', letters, numbers));
}

async function addLetters(tx: Transaction, rows: ReturnType<typeof letterRows>): Promise<void> {
  for (const portion of inPortions(rows)) await tx.insert(letter).values(portion);
}
