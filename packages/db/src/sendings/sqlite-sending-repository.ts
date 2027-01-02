import {
  UnreadableSendingError,
  calledOff,
  changesAtEnd,
  changesByAnswer,
  changesByList,
  changesBySettling,
  cutOff,
  decideAct,
  decideApproval,
  decideMeaning,
  inDoubt,
  keepOnce,
  keptOf,
  letterName,
  isLastSaid,
  isTellingAbout,
  isFor,
  isYesFor,
  remindersLeftOut,
  remindersLeftOutBy,
  standingOf,
  undoneDecisions,
} from '@unlisted/core';
import type {
  Answer,
  AnsweredLetter,
  AnswerChanges,
  AnswerResult,
  AnswerToList,
  Approval,
  ApproveResult,
  ClosedLetter,
  Clock,
  JobArguments,
  JobId,
  JobToQueue,
  KeptLetter,
  LetterInDoubt,
  MeaningResult,
  MeaningToSave,
  MeaningWord,
  NewAuditEntry,
  PastedAnswer,
  PersonId,
  ReplyId,
  RequestRef,
  Said,
  SaidOnPage,
  SameTextBefore,
  SendingBegin,
  SendingEnd,
  SendingRepository,
  SendId,
  SettledLetter,
  StateChange,
  StoredSending,
  Tries,
  UndoneDecision,
} from '@unlisted/core';
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from 'drizzle-orm';
import { toRow } from '../audit/audit-row.js';
import { counted, queued } from '../jobs/job-row.js';
import { fromJson } from '../notifications/stored-json.js';
import { meaningColumns, saidIn, toAnswer } from '../replies/meaning-row.js';
import { addPastedInSqlite } from '../replies/pasted-answers.js';
import { inPortions } from '../requests/request-row.js';
import {
  answerRowsOf,
  answered,
  giveOtherVersion,
  giveOtherVersions,
  keep,
  keepRemindersBack,
  modelOf,
  type Database,
  type Transaction,
} from '../requests/sqlite-request-repository.js';
import * as schema from '../schema/sqlite.js';
import { damagedPlace } from '../sqlite-errors.js';
import {
  NO_TEXT,
  anyState,
  anyWord,
  approvedRows,
  endedColumns,
  isInDoubt,
  nextNumber,
  sendingRow,
  toAnswered,
  toDoubts,
  toKeptRow,
  toLetterOfRow,
  toSending,
  toTries,
  type LetterOfRow,
} from './sending-row.js';

const { auditEvent, job, letter, person, reply, sending, sendingLetter } = schema;

const APPROVAL = { id: sending.id, fingerprint: sending.fingerprint };
const LETTER = { ...getTableColumns(sendingLetter), state: anyState(sendingLetter.state) };
const ANSWERED = {
  requestRef: sendingLetter.requestRef,
  followUp: sendingLetter.followUp,
  brokerName: sendingLetter.brokerName,
  fingerprint: sendingLetter.fingerprint,
  said: anyWord(sendingLetter.said),
};

export class SqliteSendingRepository implements SendingRepository {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  approve(
    approval: Approval,
    added: JobToQueue,
    entry: NewAuditEntry,
    said: SaidOnPage = {},
  ): Promise<ApproveResult> {
    const { personId } = approval;
    return this.alone(personId, (tx): ApproveResult => {
      const { profileVersion } = person;
      const known = tx.select({ profileVersion }).from(person).where(eq(person.id, personId)).get();
      const unfinished = tx
        .select({ id: sending.id, jobId: sending.jobId, beganAt: sending.beganAt })
        .from(sending)
        .where(and(eq(sending.personId, personId), isNull(sending.endedAt)))
        .get();
      const { closesUnfinished, letters, result } = decideApproval(
        {
          profileVersion: known?.profileVersion,
          listVersion: modelOf(tx, personId).lettersVersion,
          isAnyInDoubt: doubtsOf(tx, personId).length > 0,
          closed: closedOf(tx, personId),
          ...actsOf(tx, personId),
          unfinished: unfinished && { isJobOpen: isJobOpen(tx, unfinished.jobId) },
        },
        approval,
        said,
      );
      if (result === 'may-arrive-twice') return { result, letters };
      if (result === 'on-their-way') {
        if (unfinished === undefined) throw new Error('There is no unfinished send');
        return { result, sendId: unfinished.id as SendId };
      }
      if (closesUnfinished && unfinished !== undefined) {
        giveUp(tx, unfinished.id, approval.approvedAt, unfinished.beganAt !== null);
      }
      if (result !== 'approved') return { result };
      const numbers = tx
        .select({ number: sending.number })
        .from(sending)
        .where(eq(sending.personId, personId))
        .all();
      const number = nextNumber(numbers.map((each) => each.number));
      tx.insert(sending)
        .values(sendingRow(approval, added.id, number))
        .run();
      for (const rows of inPortions(approvedRows(approval))) {
        tx.insert(sendingLetter).values(rows).run();
      }
      const about = { approved: approval.fingerprint };
      tx.insert(job)
        .values(queued({ ...added, personId, kind: 'send_approved', arguments: about }))
        .run();
      keepRemindersBack(tx, personId, remindersLeftOut(approval.letters), approval.approvedAt);
      tx.insert(auditEvent).values(toRow(entry, this.clock.now())).run();
      return { result };
    });
  }

  act(
    personId: PersonId,
    about: JobArguments,
    added: JobToQueue,
    answer?: Pick<PastedAnswer, 'ref' | 'text'>,
  ): Promise<ReturnType<typeof decideAct> | SameTextBefore> {
    return this.alone(personId, (tx) => {
      const { id } = person;
      const unfinished = tx
        .select({ jobId: sending.jobId })
        .from(sending)
        .where(and(eq(sending.personId, personId), isNull(sending.endedAt)))
        .get();
      const result = decideAct({
        isPersonThere: tx.select({ id }).from(person).where(eq(id, personId)).get() !== undefined,
        isSendOpen: unfinished !== undefined && isJobOpen(tx, unfinished.jobId),
        inDoubt: doubtsOf(tx, personId).map(({ state }) => state),
      });
      if (result === 'queued') {
        const { createdAt: pastedAt, id: jobId, requestedBy: pastedBy } = added;
        const same =
          answer && addPastedInSqlite(tx, personId, { ...answer, jobId, pastedAt, pastedBy });
        if (same !== undefined) return same;
        tx.insert(job)
          .values(queued({ ...added, personId, kind: 'act', arguments: about }))
          .run();
        keepRemindersBack(tx, personId, remindersLeftOutBy(about), added.createdAt);
      }
      return result;
    });
  }

  sayMeaning(
    personId: PersonId,
    said: MeaningToSave,
    entry: NewAuditEntry,
  ): Promise<MeaningResult> {
    const { act, at, ref, replyId } = said;
    return this.alone(personId, (tx) => {
      const { id } = person;
      const rows = answerRowsOf(tx, personId, ref);
      const row = rows.find((each) => each.id === replyId);
      const its = and(eq(reply.personId, personId), eq(reply.id, replyId));
      const words = tx
        .select({ text: sql<unknown>`${reply.text}` })
        .from(reply)
        .where(its)
        .get();
      const unfinished = tx
        .select({ id: sending.id, jobId: sending.jobId, beganAt: sending.beganAt })
        .from(sending)
        .where(and(eq(sending.personId, personId), isNull(sending.endedAt)))
        .get();
      const jobState = unfinished && stateOf(tx, unfinished.jobId);
      const send = isOpen(jobState) ? unfinished : undefined;
      const isAnyWaiting = isLetterWaiting(tx, personId, ref);
      const { endsSend, result } = decideMeaning(
        {
          isPersonThere: tx.select({ id }).from(person).where(eq(id, personId)).get() !== undefined,
          reply: row && {
            said: saidIn(personId, row),
            text: typeof words?.text === 'string' ? words.text : undefined,
          },
          last: standingOf(rows.map((each) => toAnswer(personId, each))).last,
          listVersion: modelOf(tx, personId).lettersVersion,
          send: send && {
            isAtWork: jobState === 'running' || send.beganAt !== null,
            hasItsLetter: isAnyWaiting || lettersOf(tx, send.id as SendId).some(isFor(ref)),
          },
          inDoubt: doubtsOf(tx, personId).map(({ state }) => state),
          isActing: isTellingAbout(
            tx
              .select({ about: sql<unknown>`${job.arguments}` })
              .from(job)
              .where(and(eq(job.personId, personId), eq(job.kind, 'act'), eq(job.state, 'running')))
              .all()
              .map(({ about }) => fromJson(about)),
            ref,
          ),
        },
        said,
      );
      if (result !== 'said' && result !== 'same') return result;
      if (endsSend && send !== undefined) {
        tx.update(sending)
          .set(endedColumns(calledOff(at)))
          .where(eq(sending.id, send.id))
          .run();
      }
      if (result === 'said') {
        tx.update(reply)
          .set({
            ...meaningColumns(personId, said),
            readAt: sql`coalesce(${reply.readAt}, ${sql.param(at, reply.readAt)})`,
          })
          .where(its)
          .run();
        tx.insert(auditEvent).values(toRow(entry, this.clock.now())).run();
        // The list of letters is another one only when one of them is to this company.
        (isAnyWaiting ? giveOtherVersions : giveOtherVersion)(tx, personId);
      }
      if (act !== undefined) {
        const { about, job: added } = act;
        tx.insert(job)
          .values(queued({ ...added, personId, kind: 'act', arguments: about }))
          .run();
      }
      return result;
    });
  }

  isStillSaid(personId: PersonId, replyId: ReplyId, meaning: MeaningWord): Promise<boolean> {
    return this.alone(personId, (tx) =>
      isLastSaid(
        answerRowsOf(tx, personId).map((row) => toAnswer(personId, row)),
        replyId,
        meaning,
      ),
    );
  }

  listUndone(personId: PersonId): Promise<readonly UndoneDecision[]> {
    return this.reading(personId, (tx) => actsOf(tx, personId).undone);
  }

  find(personId: PersonId, sendId: SendId): Promise<StoredSending | undefined> {
    return this.read(personId, eq(sending.id, sendId));
  }

  findLast(personId: PersonId): Promise<StoredSending | undefined> {
    return this.read(personId);
  }

  findByJob(personId: PersonId, jobId: JobId): Promise<StoredSending | undefined> {
    return this.read(personId, eq(sending.jobId, jobId));
  }

  begin(
    personId: PersonId,
    sendId: SendId,
    { at, isOneMore, jobId, tries, yes }: SendingBegin,
  ): Promise<boolean> {
    return this.alone(personId, (tx) => {
      const its = and(
        eq(sending.id, sendId),
        eq(sending.personId, personId),
        eq(sending.jobId, jobId),
        isNull(sending.beganAt),
        isNull(sending.endedAt),
      );
      const free = tx.select(APPROVAL).from(sending).where(its).get();
      if (free === undefined) return false;
      const running = and(eq(job.id, jobId), eq(job.state, 'running'));
      if (tx.select({ id: job.id }).from(job).where(running).get() === undefined) return false;
      const approved = lettersOf(tx, sendId);
      if (!isYesFor(free, approved, yes)) return false;
      const kept = tx
        .select({ keptBefore: count() })
        .from(letter)
        .where(and(eq(letter.personId, personId), eq(letter.status, 'sent')))
        .get();
      tx.update(sending)
        .set({ beganAt: at, tries, isOneMore, keptBefore: kept?.keptBefore ?? 0 })
        .where(its)
        .run();
      const numbers = new Map(approved.map((each) => [letterName(each), each.number]));
      for (const each of yes.letters) {
        const { subject, text, to: recipient } = each;
        tx.update(sendingLetter)
          .set({ state: 'open', recipient, subject, text })
          .where(isLetter(sendId, numbers.get(letterName(each)) ?? 0))
          .run();
      }
      return true;
    });
  }

  end(
    personId: PersonId,
    sendId: SendId,
    end: SendingEnd,
    entries: readonly NewAuditEntry[],
  ): Promise<boolean> {
    return this.alone(personId, (tx) => {
      const found = one(tx, personId, sendId);
      if (found === undefined) return false;
      const hasEnded = found.endedAt !== null;
      const changes = changesAtEnd(lettersOf(tx, sendId), end, hasEnded);
      if (hasEnded && changes.length === 0) return true;
      if (!hasEnded || found.stopped === 'cut-off') {
        tx.update(sending)
          .set({ ...endedColumns(end), tries: end.tries, isOneMore: end.isOneMore })
          .where(eq(sending.id, sendId))
          .run();
      }
      save(tx, personId, found, changes, { sentAt: end.at });
      for (const entry of entries) {
        tx.insert(auditEvent).values(toRow(entry, this.clock.now())).run();
      }
      return true;
    });
  }

  listInDoubt(personId: PersonId): Promise<readonly LetterInDoubt[]> {
    return this.reading(personId, (tx) => doubtsOf(tx, personId));
  }

  answer(
    personId: PersonId,
    { letters, said, ...about }: Answer,
    added: JobToQueue,
    entry: NewAuditEntry,
  ): Promise<AnswerResult> {
    return this.saveAnswers(personId, about, added, [entry], (stored) => {
      const changes = changesByAnswer(stored, letters, said);
      return changes && [{ said, changes }];
    });
  }

  answerList(
    personId: PersonId,
    { about, ...send }: AnswerToList,
    added: JobToQueue,
    entries: readonly NewAuditEntry[],
  ): Promise<AnswerResult> {
    return this.saveAnswers(personId, send, added, entries, (stored) =>
      changesByList(stored, about),
    );
  }

  private saveAnswers(
    personId: PersonId,
    { at, sendId }: Pick<Answer, 'at' | 'sendId'>,
    added: JobToQueue,
    entries: readonly NewAuditEntry[],
    decide: (letters: readonly LetterOfRow[]) => readonly AnswerChanges<LetterOfRow>[] | undefined,
  ): Promise<AnswerResult> {
    return this.alone(personId, (tx): AnswerResult => {
      const found = one(tx, personId, sendId);
      if (found === undefined) return 'look-again';
      if (isJobOpen(tx, found.jobId)) return 'on-their-way';
      const answers = decide(lettersOf(tx, sendId));
      if (answers === undefined) return 'look-again';
      const isClosing = answers.some(({ said }) => said === 'close-anyway');
      if (isClosing && actsOf(tx, personId).isActing) return 'still-telling';
      if (found.endedAt === null) giveUp(tx, sendId, at, found.beganAt !== null);
      for (const { said, changes } of answers) save(tx, personId, found, changes, { said });
      if (answers.some(({ changes }) => changes.some(({ state }) => state === 'to-mark'))) {
        const about = { action: 'mark-sent' } as const;
        tx.insert(job)
          .values(queued({ ...added, personId, kind: 'act', arguments: about }))
          .run();
      }
      for (const entry of entries) {
        tx.insert(auditEvent).values(toRow(entry, this.clock.now())).run();
      }
      return 'answered';
    });
  }

  settle(personId: PersonId, letters: readonly SettledLetter[]): Promise<boolean> {
    return this.alone(personId, (tx) => {
      let isChanged = false;
      for (const sendId of new Set(letters.map((each) => each.sendId))) {
        const found = one(tx, personId, sendId);
        if (found === undefined) continue;
        const its = letters.filter((each) => each.sendId === sendId);
        const changes = changesBySettling(lettersOf(tx, sendId), its);
        if (changes.length === 0) continue;
        save(tx, personId, found, changes, {});
        isChanged = true;
      }
      return isChanged;
    });
  }

  listAnswered(personId: PersonId): Promise<readonly AnsweredLetter[]> {
    return this.reading(personId, (tx) =>
      tx
        .select(ANSWERED)
        .from(sendingLetter)
        .innerJoin(sending, eq(sending.id, sendingLetter.sendId))
        .where(and(eq(sending.personId, personId), isNotNull(sendingLetter.said)))
        .orderBy(sending.number, sendingLetter.number)
        .all()
        .map(toAnswered),
    );
  }

  listTries(personId: PersonId, since: Date): Promise<readonly Tries[]> {
    return this.reading(personId, (tx) =>
      tx
        .select()
        .from(sending)
        .where(and(eq(sending.personId, personId), isNotNull(sending.beganAt)))
        .orderBy(sending.number)
        .all()
        .flatMap((row) => toTries(since, row)),
    );
  }

  private read(personId: PersonId, which?: SQL): Promise<StoredSending | undefined> {
    return this.reading(personId, (tx) => {
      const row = tx
        .select()
        .from(sending)
        .where(and(eq(sending.personId, personId), which))
        .orderBy(desc(sending.number))
        .limit(1)
        .get();
      if (row === undefined) return undefined;
      const letters = tx
        .select(LETTER)
        .from(sendingLetter)
        .where(eq(sendingLetter.sendId, row.id))
        .orderBy(sendingLetter.number)
        .all();
      return toSending(row, letters);
    });
  }

  /** Everything that `work` reads is from the same moment, whatever other processes write. */
  private reading<Result>(personId: PersonId, work: (tx: Transaction) => Result): Promise<Result> {
    return answered(() => sayingWhere(personId, () => this.db.transaction(work)));
  }

  /** While `work` goes on, no other process can write, so what it has read stays true. */
  private alone<Result>(personId: PersonId, work: (tx: Transaction) => Result): Promise<Result> {
    return answered(() =>
      sayingWhere(personId, () => this.db.transaction(work, { behavior: 'immediate' })),
    );
  }
}

/** SQLite stores bytes where a text or a number belongs, and a query then fails as a whole. */
function sayingWhere<Result>(personId: PersonId, work: () => Result): Result {
  try {
    return work();
  } catch (error) {
    const place = damagedPlace(error);
    throw place === undefined ? error : new UnreadableSendingError(personId, place);
  }
}

type Row = typeof sending.$inferSelect;

const one = (tx: Transaction, personId: PersonId, sendId: SendId): Row | undefined =>
  tx
    .select()
    .from(sending)
    .where(and(eq(sending.id, sendId), eq(sending.personId, personId)))
    .get();

const isToGoFirst = and(isNull(sendingLetter.followUp), eq(sendingLetter.part, 'send'));

const isLetter = (sendId: string, number: number): SQL | undefined =>
  and(eq(sendingLetter.sendId, sendId), eq(sendingLetter.number, number));

const lettersOf = (tx: Transaction, sendId: SendId): LetterOfRow[] =>
  tx
    .select(LETTER)
    .from(sendingLetter)
    .where(eq(sendingLetter.sendId, sendId))
    .orderBy(sendingLetter.number)
    .all()
    .map(toLetterOfRow);

function doubtsOf(tx: Transaction, personId: PersonId): LetterInDoubt[] {
  const rows = tx
    .select({ jobId: sending.jobId, letter: LETTER })
    .from(sendingLetter)
    .innerJoin(sending, eq(sending.id, sendingLetter.sendId))
    .where(and(eq(sending.personId, personId), isInDoubt(sendingLetter.state)))
    .orderBy(sending.number, sendingLetter.number)
    .all();
  if (rows.length === 0) return [];
  const { requestRef, sendId } = sendingLetter;
  const sends = [...new Set(rows.map((row) => row.letter.sendId))];
  const first = tx
    .select({ sendId, requestRef })
    .from(sendingLetter)
    .where(and(inArray(sendId, sends), isToGoFirst))
    .all();
  return toDoubts(rows, first);
}

const stateOf = (tx: Transaction, jobId: string): string | undefined =>
  tx.select({ state: job.state }).from(job).where(eq(job.id, jobId)).get()?.state;
const isOpen = (state: string | undefined): boolean => state === 'queued' || state === 'running';
const isJobOpen = (tx: Transaction, jobId: string): boolean => isOpen(stateOf(tx, jobId));

const isLetterWaiting = (tx: Transaction, personId: PersonId, ref: RequestRef): boolean =>
  tx
    .select({ number: letter.number })
    .from(letter)
    .where(
      and(eq(letter.personId, personId), eq(letter.status, 'waiting'), eq(letter.requestRef, ref)),
    )
    .limit(1)
    .get() !== undefined;

/** Whether a job is open that may tell upstream something, and what those before it have left undone. */
function actsOf(
  tx: Transaction,
  personId: PersonId,
): { readonly isActing: boolean; readonly undone: readonly UndoneDecision[] } {
  const { id, state } = job;
  const jobs = tx
    // As they are stored, because one that is damaged would fail the whole query.
    .select({ id, state: sql<unknown>`${state}`, about: sql<unknown>`${job.arguments}` })
    .from(job)
    .where(and(eq(job.personId, personId), eq(job.kind, 'act')))
    .orderBy(counted(job.sequence), id)
    .all()
    .map(({ about, ...row }) => ({ ...row, id: row.id as JobId, arguments: fromJson(about) }));
  return {
    isActing: jobs.some((each) => each.state === 'queued' || each.state === 'running'),
    undone: undoneDecisions(jobs),
  };
}

/** Whatever is in the state of such a letter: what the person said is what counts. */
function closedOf(tx: Transaction, personId: PersonId): ClosedLetter[] {
  return tx
    .select({ letter: LETTER })
    .from(sendingLetter)
    .innerJoin(sending, eq(sending.id, sendingLetter.sendId))
    .where(and(eq(sending.personId, personId), eq(sendingLetter.said, 'close-anyway')))
    .all()
    .map((row) => toLetterOfRow(row.letter));
}

function giveUp(tx: Transaction, sendId: string, at: Date, isBegun: boolean): void {
  tx.update(sending)
    .set(endedColumns(cutOff(at, isBegun)))
    .where(eq(sending.id, sendId))
    .run();
}

function save(
  tx: Transaction,
  personId: PersonId,
  { id, keptBefore }: Pick<Row, 'id' | 'keptBefore'>,
  changes: readonly StateChange<LetterOfRow>[],
  { said, sentAt }: { readonly said?: Said; readonly sentAt?: Date },
): void {
  for (const { letter: its, state } of changes) {
    tx.update(sendingLetter)
      .set({
        state,
        ...(said === undefined ? {} : { said }),
        ...(inDoubt(state) === undefined ? NO_TEXT : {}),
      })
      .where(isLetter(id, its.number))
      .run();
  }
  const went = changes.flatMap(({ isKept, letter: its }): KeptLetter[] =>
    isKept && its.given !== undefined ? [keptOf(its, its.given, sentAt)] : [],
  );
  const since = and(eq(letter.personId, personId), eq(letter.status, 'sent'));
  const rows =
    went.length === 0
      ? []
      : tx
          .select()
          .from(letter)
          .where(and(since, gt(letter.number, keptBefore)))
          .orderBy(letter.number)
          .all();
  const { added, completed } = keepOnce(rows.map(toKeptRow), went);
  for (const { letter: its, row } of completed) {
    tx.update(letter)
      .set({ recipient: its.to ?? null, subject: its.subject ?? null, sentAt: its.sentAt ?? null })
      .where(and(since, eq(letter.number, row.number)))
      .run();
  }
  keep(tx, personId, added);
  giveOtherVersions(tx, personId);
}
