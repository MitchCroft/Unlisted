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
import { and, asc, eq, getTableColumns, inArray, sql, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { toRow } from '../audit/audit-row.js';
import { fromJson } from '../notifications/stored-json.js';
import { NOTHING_SAID, type RawAnswerRow } from '../replies/meaning-row.js';
import * as schema from '../schema/sqlite.js';
import { damagedPlace } from '../sqlite-errors.js';
import {
  keptBackRow,
  meaningsToForget,
  rowsWithout,
  toKeptBack,
  type RawKeptBackRow,
} from './kept-back-row.js';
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
  savedIn,
  toList,
  toModel,
  toRequestWithLetters,
  toStored,
  withoutTime,
  type ModelRow,
  type Read,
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

/** Whatever is stored there, also when it is no number. */
const VERSION = sql<string>`quote(${readModel.version})`;
/** Whatever is stored there. */
const MARK = sql<unknown>`${readModel.fingerprint}`;
const READ_FROM = sql<unknown>`${readModel.readFrom}`;
/** Always another one. A damaged one can be anything, also a number that does not change by adding 1. */
const NEXT_VERSION = sql<number>`case
  when ${readModel.version} between 1 and ${sql.raw(String(HIGHEST_VERSION))}
  then ${readModel.version} + 1 else 1 end`;

/** What is no text is none that an approval can stand for. */
const LETTERS_VERSION = sql<string>`case
  when typeof(${readModel.lettersVersion}) = 'text' then ${readModel.lettersVersion} else '' end`;
const ANOTHER_LIST = sql<string>`lower(hex(randomblob(16)))`;
/** As it is. One that is damaged becomes another one. */
const SAME_LIST = sql`case when ${LETTERS_VERSION} = '' then ${ANOTHER_LIST}
  else ${readModel.lettersVersion} end`;

export class SqliteRequestRepository implements RequestRepository {
  constructor(private readonly db: Database) {}

  list(personId: PersonId): Promise<RequestList> {
    return this.atOnce((tx) => {
      const its = eq(requestView.personId, personId);
      const from = (which: SQL | undefined) =>
        tx.select(SUMMARY).from(requestView).where(which).orderBy(requestView.requestRef);
      const list = toList(
        modelOf(tx, personId),
        eachRow(() => from(its).all(), readSummary, {
          rows: () => requestIds(tx, its),
          one: (rowid) => from(isRow(rowid)).all(),
        }),
        notesOf(tx, personId),
      );
      return markedIn(list, notCoveredOf(tx, personId));
    });
  }

  find(personId: PersonId, ref: RequestRef): Promise<RequestWithLetters | undefined> {
    return this.atOnce((tx) => {
      const [request] = requestsOf(tx, personId, readRequest, ref);
      if (request === undefined) return undefined;
      const found = toRequestWithLetters(
        personId,
        request,
        lettersOf(tx, personId, 'waiting', readWaiting, ref),
        lettersOf(tx, personId, 'sent', readKept, ref),
      );
      return { ...found, request: marked(found.request, notCoveredOf(tx, personId)) };
    });
  }

  listWaiting(personId: PersonId): Promise<readonly WaitingLetter[]> {
    return this.atOnce((tx) =>
      everyWaiting(personId, lettersOf(tx, personId, 'waiting', readWaiting)),
    );
  }

  load(personId: PersonId): Promise<StoredRequests | undefined> {
    return this.atOnce((tx) => {
      if (!isThere(tx, personId)) return undefined;
      return toStored(
        modelOf(tx, personId),
        requestsOf(tx, personId, readSaved),
        lettersOf(tx, personId, 'waiting', readWaiting),
        lettersOf(tx, personId, 'sent', readKept),
        notCoveredOf(tx, personId),
      );
    });
  }

  saveNotCovered(personId: PersonId, refs: readonly RequestRef[]): Promise<boolean> {
    return this.alone((tx) => {
      if (!isThere(tx, personId)) return false;
      tx.delete(requestNotCovered).where(eq(requestNotCovered.personId, personId)).run();
      for (const those of inPortions([...new Set(refs)])) {
        const rows = those.map((requestRef) => ({ personId, requestRef }));
        tx.insert(requestNotCovered).values(rows).run();
      }
      return true;
    });
  }

  save(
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
    return this.alone((tx) => {
      const current = tx
        .select({ version: VERSION })
        .from(readModel)
        .where(eq(readModel.personId, personId))
        .get();
      if ((current?.version ?? NO_MODEL.version) !== basedOn) return false;
      if (current === undefined && !isThere(tx, personId)) return false;

      const its = eq(requestView.personId, personId);
      if (removed === 'all') tx.delete(requestView).where(its).run();
      const gone = [...(removed === 'all' ? [] : removed), ...changed.map(({ ref }) => ref)];
      for (const refs of inPortions(gone)) {
        tx.delete(requestView)
          .where(and(its, inArray(requestView.requestRef, refs)))
          .run();
      }
      for (const requests of inPortions(changed)) {
        const rows = requests.map((request) => requestRow(personId, request));
        tx.insert(requestView).values(rows).run();
      }
      if (waiting !== undefined) {
        tx.delete(letter)
          .where(and(eq(letter.personId, personId), eq(letter.status, 'waiting')))
          .run();
        addLetters(tx, letterRows(personId, 'waiting', waiting));
      }
      keep(tx, personId, sent);
      const model = { readAt, readFrom: readFrom ?? null };
      tx.insert(readModel)
        .values({ personId, version: 1, ...model, lettersVersion: ANOTHER_LIST })
        .onConflictDoUpdate({
          target: readModel.personId,
          set: {
            version: NEXT_VERSION,
            ...model,
            lettersVersion: waiting === undefined && !isOtherCopy ? SAME_LIST : ANOTHER_LIST,
          },
        })
        .run();
      if (news !== undefined) tx.insert(untoldNews).values(newsRow(personId, news)).run();
      return true;
    });
  }

  replaceMark(
    personId: PersonId,
    was: StoredMark,
    now: RecordMark,
    audited?: Parameters<RequestRepository['replaceMark']>[3],
  ): Promise<boolean> {
    return this.alone((tx) => {
      if (!isThere(tx, personId) || !isSameMark(modelOf(tx, personId).mark, was)) return false;
      const fingerprint = markText(now);
      tx.insert(readModel)
        .values({ personId, version: 1, fingerprint })
        .onConflictDoUpdate({ target: readModel.personId, set: { fingerprint } })
        .run();
      if (audited !== undefined) {
        tx.insert(schema.auditEvent).values(toRow(audited.entry, audited.at)).run();
      }
      return true;
    });
  }

  addSent(personId: PersonId, letters: readonly KeptLetter[]): Promise<boolean> {
    return this.alone((tx) => {
      if (!isThere(tx, personId)) return false;
      keep(tx, personId, letters);
      giveOtherVersions(tx, personId);
      return true;
    });
  }

  listBehind(): Promise<readonly PersonId[]> {
    const { fingerprint, personId, readFrom } = readModel;
    return answered(() =>
      this.db
        .select({ personId })
        .from(readModel)
        .where(sql`${fingerprint} like 'left:%' and ${fingerprint} is not 'left:' || ${readFrom}`)
        .orderBy(personId)
        .all()
        .map((row) => asPersonId(row.personId)),
    );
  }

  addNews(personId: PersonId, news: News): Promise<boolean> {
    return this.alone((tx) => {
      const row = newsRow(personId, news);
      if (!isThere(tx, personId)) return false;
      tx.insert(untoldNews).values(row).run();
      return true;
    });
  }

  listNews(personId?: PersonId): Promise<readonly UntoldNews[]> {
    const { id, personId: of, jobId, startedAt, happened } = untoldNews;
    return answered(() =>
      this.db
        // As they are stored: Drizzle fails for the whole query when one of them is damaged.
        .select({
          id,
          personId: of,
          jobId: sql<unknown>`${jobId}`,
          startedAt: sql<unknown>`${startedAt}`,
          happened: sql<unknown>`${happened}`,
        })
        .from(untoldNews)
        .where(personId === undefined ? undefined : eq(of, personId))
        .orderBy(asc(id))
        .all()
        .map((row) =>
          toUntoldNews({
            ...row,
            startedAt: typeof row.startedAt === 'number' ? new Date(row.startedAt) : row.startedAt,
            happened: fromJson(row.happened),
          }),
        ),
    );
  }

  removeNews(ids: readonly number[]): Promise<void> {
    return this.alone((tx) => {
      for (const portion of inPortions(ids)) {
        tx.delete(untoldNews).where(inArray(untoldNews.id, portion)).run();
      }
    });
  }

  isAnyWithoutTime(personId: PersonId): Promise<boolean> {
    return answered(
      () =>
        this.db
          .select({ number: letter.number })
          .from(letter)
          .where(withoutTime(letter, personId))
          .limit(1)
          .all().length > 0,
    );
  }

  listPutAway(personId: PersonId): Promise<ReadonlyMap<RequestRef, string>> {
    const { about, personId: of, requestRef } = complaintPutAway;
    return answered(() => {
      const rows = this.db
        .select({ ref: sql<unknown>`${requestRef}`, about: sql<unknown>`${about}` })
        .from(complaintPutAway)
        .where(eq(of, personId))
        .all();
      return new Map(
        rows.flatMap((row) =>
          typeof row.ref === 'string' && typeof row.about === 'string'
            ? [[asRequestRef(row.ref), row.about]]
            : [],
        ),
      );
    });
  }

  putAway(personId: PersonId, ref: RequestRef, about: string): Promise<boolean> {
    return this.alone((tx) => {
      if (!isThere(tx, personId)) return false;
      tx.insert(complaintPutAway)
        .values({ personId, requestRef: ref, about })
        .onConflictDoUpdate({
          target: [complaintPutAway.personId, complaintPutAway.requestRef],
          set: { about },
        })
        .run();
      return true;
    });
  }

  bringBack(personId: PersonId, ref: RequestRef): Promise<void> {
    const { personId: of, requestRef } = complaintPutAway;
    return answered(() => {
      this.db
        .delete(complaintPutAway)
        .where(and(eq(of, personId), eq(requestRef, ref)))
        .run();
    });
  }

  listKeptBack(personId: PersonId): Promise<KeptBack> {
    return this.atOnce((tx) =>
      toKeptBack(personId, keptBackOf(tx, personId), answerRowsOf(tx, personId)),
    );
  }

  letReminderGo(
    personId: PersonId,
    ref: RequestRef,
    others: readonly RequestRef[],
    { at, entry }: Parameters<RequestRepository['letReminderGo']>[3],
  ): Promise<boolean> {
    return this.alone((tx) => {
      const answers = answerRowsOf(tx, personId);
      const left = rowsWithout(personId, keptBackOf(tx, personId), ref, others, at, answers);
      if (left === undefined) return false;
      for (const id of meaningsToForget(personId, answers, ref)) {
        tx.update(reply)
          .set(NOTHING_SAID)
          .where(and(eq(reply.personId, personId), eq(reply.id, id)))
          .run();
      }
      tx.delete(reminderKeptBack).where(eq(reminderKeptBack.personId, personId)).run();
      for (const rows of inPortions(left)) tx.insert(reminderKeptBack).values(rows).run();
      tx.insert(auditEvent).values(toRow(entry, at)).run();
      return true;
    });
  }

  /** Everything that `work` reads is from the same moment, whatever other processes write. */
  private atOnce<Result>(work: (tx: Transaction) => Result): Promise<Result> {
    return answered(() => this.db.transaction(work));
  }

  /** While `work` goes on, no other process can write, so what it has read stays true. */
  private alone<Result>(work: (tx: Transaction) => Result): Promise<Result> {
    return answered(() => this.db.transaction(work, { behavior: 'immediate' }));
  }
}

export type Database = BetterSQLite3Database<typeof schema>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** The driver answers at once. What it throws in here becomes a rejection. */
export const answered = <Result>(work: () => Result): Promise<Result> =>
  new Promise((resolve) => {
    resolve(work());
  });

const isThere = (tx: Transaction, personId: PersonId): boolean =>
  tx.select({ id: person.id }).from(person).where(eq(person.id, personId)).get() !== undefined;

const notCoveredOf = (tx: Transaction, personId: PersonId): ReadonlySet<RequestRef> =>
  new Set(
    tx
      .select({ ref: sql<unknown>`${requestNotCovered.requestRef}` })
      .from(requestNotCovered)
      .where(eq(requestNotCovered.personId, personId))
      .all()
      .flatMap(({ ref }) => (typeof ref === 'string' ? [asRequestRef(ref)] : [])),
  );

/** As they are stored: Drizzle fails for the whole query when one of them is damaged. */
const keptBackOf = (db: Pick<Database, 'select'>, personId: PersonId): readonly RawKeptBackRow[] =>
  db
    .select({
      requestRef: sql<unknown>`${reminderKeptBack.requestRef}`,
      reason: sql<unknown>`${reminderKeptBack.reason}`,
      since: sql<unknown>`${reminderKeptBack.since}`,
      checksum: sql<unknown>`${reminderKeptBack.checksum}`,
    })
    .from(reminderKeptBack)
    .where(eq(reminderKeptBack.personId, personId))
    .all()
    .map((row) => ({
      ...row,
      since: typeof row.since === 'number' ? new Date(row.since) : undefined,
    }));

/** What is known of each answer of a company, without its text, also as it is stored. */
export const answerRowsOf = (
  db: Pick<Database, 'select'>,
  personId: PersonId,
  ref?: RequestRef,
): readonly RawAnswerRow[] =>
  db
    .select({
      id: sql<unknown>`${reply.id}`,
      requestRef: sql<unknown>`${reply.requestRef}`,
      number: sql<unknown>`${reply.number}`,
      class: sql<unknown>`${reply.class}`,
      meaning: sql<unknown>`${reply.meaning}`,
      meaningBy: sql<unknown>`${reply.meaningBy}`,
      meaningAt: sql<unknown>`${reply.meaningAt}`,
      meaningChecksum: sql<unknown>`${reply.meaningChecksum}`,
    })
    .from(reply)
    .where(
      and(eq(reply.personId, personId), ref === undefined ? undefined : eq(reply.requestRef, ref)),
    )
    .all()
    .map((row) => ({
      ...row,
      meaningAt: typeof row.meaningAt === 'number' ? new Date(row.meaningAt) : undefined,
    }));

/** From now on no reminder goes to the companies of these requests. */
export function keepRemindersBack(
  tx: Transaction,
  personId: PersonId,
  refs: readonly string[],
  since: Date,
): void {
  for (const ref of refs) {
    const row = keptBackRow(personId, ref, 'left-out', since);
    tx.insert(reminderKeptBack).values(row).onConflictDoNothing().run();
  }
}

export function modelOf(tx: Transaction, personId: PersonId): ModelRow {
  const { readAt } = readModel;
  const its = eq(readModel.personId, personId);
  const row = tx
    .select({
      version: VERSION,
      lettersVersion: LETTERS_VERSION,
      mark: MARK,
      readFrom: READ_FROM,
    })
    .from(readModel)
    .where(its)
    .get();
  if (row === undefined) return NO_MODEL;
  const { mark, readFrom, ...versions } = row;
  try {
    const time = tx.select({ readAt }).from(readModel).where(its).get();
    return toModel(versions, time?.readAt ?? null, mark, readFrom);
  } catch (error) {
    const damage = { ref: undefined, place: placeOf(error) };
    return { ...toModel(versions, null, mark, readFrom), damage };
  }
}

function requestsOf(
  tx: Transaction,
  personId: PersonId,
  read: typeof readRequest,
  ref?: RequestRef,
): readonly ReturnType<typeof readRequest>[] {
  const its = and(
    eq(requestView.personId, personId),
    ref === undefined ? undefined : eq(requestView.requestRef, ref),
  );
  const from = (which: SQL | undefined) =>
    tx.select(DETAILS).from(requestView).where(which).orderBy(requestView.requestRef);
  return eachRow(() => from(its).all(), read, {
    rows: () => requestIds(tx, its),
    one: (rowid) => from(isRow(rowid)).all(),
    saved: (rowid) => {
      const { requestRef, sentAt, log, checksum } = DETAILS;
      const [row] = tx
        .select({ requestRef, sentAt, log, checksum })
        .from(requestView)
        .where(isRow(rowid))
        .all();
      return row === undefined ? undefined : savedIn(row);
    },
  });
}

function lettersOf<Item>(
  tx: Transaction,
  personId: PersonId,
  status: 'waiting' | 'sent',
  read: (row: LetterRow) => Read<Item>,
  ref?: RequestRef,
): readonly Read<Item>[] {
  const its = ofStatus(personId, status, ref);
  const from = (which: SQL | undefined) =>
    tx.select(LETTER).from(letter).where(which).orderBy(letter.number);
  return eachRow(() => from(its).all(), read, {
    rows: () => letterIds(tx, its),
    one: (rowid) => from(isRow(rowid)).all(),
  });
}

function notesOf(tx: Transaction, personId: PersonId): readonly ReturnType<typeof readNote>[] {
  const its = ofStatus(personId, 'waiting');
  const from = (which: SQL | undefined) =>
    tx.select(NOTE).from(letter).where(which).orderBy(letter.number);
  return eachRow(() => from(its).all(), readNote, {
    rows: () => letterIds(tx, its),
    one: (rowid) => from(isRow(rowid)).all(),
  });
}

const ofStatus = (
  personId: PersonId,
  status: 'waiting' | 'sent',
  ref?: RequestRef,
): SQL | undefined =>
  and(
    eq(letter.personId, personId),
    eq(letter.status, status),
    ref === undefined ? undefined : eq(letter.requestRef, ref),
  );

const letterIds = (tx: Transaction, its: SQL | undefined): ReturnType<OneByOne<never>['rows']> =>
  tx
    .select({
      ...ROW,
      ref: sql<unknown>`${letter.requestRef}`,
      sentAt: sql<unknown>`${letter.sentAt}`,
    })
    .from(letter)
    .where(its)
    .orderBy(letter.number)
    .all();
type LetterRow = Parameters<typeof readKept>[0];

/** SQLite's own number of a row. Nothing that is stored can damage it. */
const ROW = { rowid: sql<number>`rowid` };
const isRow = (rowid: number): SQL => sql`rowid = ${rowid}`;

interface OneByOne<Row> {
  readonly rows: () => readonly {
    readonly rowid: number;
    readonly ref: unknown;
    readonly sentAt: unknown;
  }[];
  readonly one: (rowid: number) => readonly Row[];
  /** What an older copy is told by, if that is not damaged. Fails when it cannot be read. */
  readonly saved?: (rowid: number) => ReturnType<typeof savedIn>;
}

const requestIds = (tx: Transaction, its: SQL | undefined): ReturnType<OneByOne<never>['rows']> =>
  tx
    .select({
      ...ROW,
      ref: sql<unknown>`${requestView.requestRef}`,
      sentAt: sql<unknown>`${requestView.sentAt}`,
    })
    .from(requestView)
    .where(its)
    .orderBy(requestView.requestRef)
    .all();

/**
 * Reads all rows, and each by itself when one of them is damaged: SQLite stores bytes where a text or a
 * number belongs, and a query then fails as a whole.
 */
function eachRow<Row, Item>(
  all: () => readonly Row[],
  read: (row: Row) => Read<Item>,
  { rows, one, saved: savedOf = () => undefined }: OneByOne<Row>,
): readonly Read<Item>[] {
  try {
    return all().map(read);
  } catch (error) {
    placeOf(error);
  }
  return rows().flatMap(({ rowid, ref, sentAt }): readonly Read<Item>[] => {
    try {
      return one(rowid).map(read);
    } catch (error) {
      const place = placeOf(error);
      const damage = { ref: typeof ref === 'string' ? asRequestRef(ref) : undefined, place };
      const saved = orUndefined(() => savedOf(rowid));
      return [{ damage, went: sentAt !== null, ...(saved === undefined ? {} : { saved }) }];
    }
  });
}

/** Undefined when the values are damaged. */
function orUndefined<Value>(read: () => Value): Value | undefined {
  try {
    return read();
  } catch (error) {
    placeOf(error);
    return undefined;
  }
}

/**
 * The table and column of a damaged value. Throws the error again when something else went wrong, such as
 * a database that does not answer.
 */
function placeOf(error: unknown): string {
  const place = damagedPlace(error);
  if (place === undefined) throw error;
  return place;
}

/** For everything that changes the letters without a look at upstream's record. */
export function giveOtherVersions(tx: Transaction, personId: PersonId): void {
  const lettersVersion = ANOTHER_LIST;
  tx.insert(readModel)
    .values({ personId, version: 1, lettersVersion })
    .onConflictDoUpdate({
      target: readModel.personId,
      set: { version: NEXT_VERSION, lettersVersion },
    })
    .run();
}

/** For a change that is not about the letters that wait, so that what was approved of them still counts. */
export function giveOtherVersion(tx: Transaction, personId: PersonId): void {
  tx.insert(readModel)
    .values({ personId, version: 1, lettersVersion: ANOTHER_LIST })
    .onConflictDoUpdate({
      target: readModel.personId,
      set: { version: NEXT_VERSION, lettersVersion: SAME_LIST },
    })
    .run();
}

export function keep(tx: Transaction, personId: PersonId, letters: readonly KeptLetter[]): void {
  if (letters.length === 0) return;
  const there = tx
    .select({ number: sql<unknown>`${letter.number}` })
    .from(letter)
    .where(and(eq(letter.personId, personId), eq(letter.status, 'sent')))
    .all();
  const numbers = numbersAfter(
    there.map(({ number }) => number),
    letters.length,
  );
  addLetters(tx, letterRows(personId, 'sent', letters, numbers));
}

function addLetters(tx: Transaction, rows: ReturnType<typeof letterRows>): void {
  for (const portion of inPortions(rows)) tx.insert(letter).values(portion).run();
}
