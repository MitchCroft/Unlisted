import {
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
import { meaningColumns, saidIn, toAnswer } from '../replies/meaning-row.js';
import { addPastedInPostgres } from '../replies/pasted-answers.js';
import { inPortions } from '../requests/request-row.js';
import type { PostgresDatabase } from '../postgres.js';
import {
  AT_ONCE,
  COMMITTED,
  answerRowsOf,
  giveOtherVersion,
  giveOtherVersions,
  keep,
  keepRemindersBack,
  lock,
  modelOf,
  type Transaction,
} from '../requests/postgres-request-repository.js';
import * as schema from '../schema/postgres.js';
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

export class PostgresSendingRepository implements SendingRepository {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly clock: Clock,
  ) {}

  approve(
    approval: Approval,
    added: JobToQueue,
    entry: NewAuditEntry,
    said: SaidOnPage = {},
  ): Promise<ApproveResult> {
    const { personId } = approval;
    return this.alone(personId, async (tx): Promise<ApproveResult> => {
      const { profileVersion } = person;
      const [known] = await tx
        .select({ profileVersion })
        .from(person)
        .where(eq(person.id, personId));
      const [unfinished] = await tx
        .select({ id: sending.id, jobId: sending.jobId, beganAt: sending.beganAt })
        .from(sending)
        .where(and(eq(sending.personId, personId), isNull(sending.endedAt)));
      const { closesUnfinished, letters, result } = decideApproval(
        {
          profileVersion: known?.profileVersion,
          listVersion: (await modelOf(tx, personId)).lettersVersion,
          isAnyInDoubt: (await doubtsOf(tx, personId)).length > 0,
          closed: await closedOf(tx, personId),
          ...(await actsOf(tx, personId)),
          unfinished: unfinished && { isJobOpen: await isJobOpen(tx, unfinished.jobId) },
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
        await giveUp(tx, unfinished.id, approval.approvedAt, unfinished.beganAt !== null);
      }
      if (result !== 'approved') return { result };
      const numbers = await tx
        .select({ number: sending.number })
        .from(sending)
        .where(eq(sending.personId, personId));
      const number = nextNumber(numbers.map((each) => each.number));
      await tx.insert(sending).values(sendingRow(approval, added.id, number));
      for (const rows of inPortions(approvedRows(approval))) {
        await tx.insert(sendingLetter).values(rows);
      }
      const about = { approved: approval.fingerprint };
      await tx
        .insert(job)
        .values(queued({ ...added, personId, kind: 'send_approved', arguments: about }));
      const leftOut = remindersLeftOut(approval.letters);
      await keepRemindersBack(tx, personId, leftOut, approval.approvedAt);
      await tx.insert(auditEvent).values(toRow(entry, this.clock.now()));
      return { result };
    });
  }

  act(
    personId: PersonId,
    about: JobArguments,
    added: JobToQueue,
    answer?: Pick<PastedAnswer, 'ref' | 'text'>,
  ): Promise<ReturnType<typeof decideAct> | SameTextBefore> {
    return this.db.transaction(async (tx) => {
      const isPersonThere = await lock(tx, personId);
      const [unfinished] = await tx
        .select({ jobId: sending.jobId })
        .from(sending)
        .where(and(eq(sending.personId, personId), isNull(sending.endedAt)));
      const result = decideAct({
        isPersonThere,
        isSendOpen: unfinished !== undefined && (await isJobOpen(tx, unfinished.jobId)),
        inDoubt: (await doubtsOf(tx, personId)).map(({ state }) => state),
      });
      if (result === 'queued') {
        const { createdAt: pastedAt, id: jobId, requestedBy: pastedBy } = added;
        const same =
          answer &&
          (await addPastedInPostgres(tx, personId, { ...answer, jobId, pastedAt, pastedBy }));
        if (same !== undefined) return same;
        await tx.insert(job).values(queued({ ...added, personId, kind: 'act', arguments: about }));
        await keepRemindersBack(tx, personId, remindersLeftOutBy(about), added.createdAt);
      }
      return result;
    }, COMMITTED);
  }

  sayMeaning(
    personId: PersonId,
    said: MeaningToSave,
    entry: NewAuditEntry,
  ): Promise<MeaningResult> {
    const { act, at, ref, replyId } = said;
    return this.alone(personId, async (tx) => {
      const { id } = person;
      const rows = await answerRowsOf(tx, personId, ref);
      const row = rows.find((each) => each.id === replyId);
      const its = and(eq(reply.personId, personId), eq(reply.id, replyId));
      const [words] = await tx.select({ text: reply.text }).from(reply).where(its);
      const [unfinished] = await tx
        .select({ id: sending.id, jobId: sending.jobId, beganAt: sending.beganAt })
        .from(sending)
        .where(and(eq(sending.personId, personId), isNull(sending.endedAt)));
      // Its job cannot begin from here on until the end, and then it finds what was decided here.
      const jobState = unfinished && (await stateOf(tx, unfinished.jobId, 'and keep it'));
      const send = isOpen(jobState) ? unfinished : undefined;
      const isAnyWaiting = await isLetterWaiting(tx, personId, ref);
      const acts = await tx
        .select({ about: job.arguments })
        .from(job)
        .where(and(eq(job.personId, personId), eq(job.kind, 'act'), eq(job.state, 'running')));
      const there = await tx.select({ id }).from(person).where(eq(id, personId));
      const { endsSend, result } = decideMeaning(
        {
          isPersonThere: there.length > 0,
          reply: row && {
            said: saidIn(personId, row),
            text: words?.text ?? undefined,
          },
          last: standingOf(rows.map((each) => toAnswer(personId, each))).last,
          listVersion: (await modelOf(tx, personId)).lettersVersion,
          send: send && {
            isAtWork: jobState === 'running' || send.beganAt !== null,
            hasItsLetter: isAnyWaiting || (await lettersOf(tx, send.id as SendId)).some(isFor(ref)),
          },
          inDoubt: (await doubtsOf(tx, personId)).map(({ state }) => state),
          isActing: isTellingAbout(
            acts.map(({ about }) => about),
            ref,
          ),
        },
        said,
      );
      if (result !== 'said' && result !== 'same') return result;
      if (endsSend && send !== undefined) {
        await tx
          .update(sending)
          .set(endedColumns(calledOff(at)))
          .where(eq(sending.id, send.id));
      }
      if (result === 'said') {
        await tx
          .update(reply)
          .set({
            ...meaningColumns(personId, said),
            readAt: sql`coalesce(${reply.readAt}, ${sql.param(at, reply.readAt)})`,
          })
          .where(its);
        await tx.insert(auditEvent).values(toRow(entry, this.clock.now()));
        // The list of letters is another one only when one of them is to this company.
        await (isAnyWaiting ? giveOtherVersions : giveOtherVersion)(tx, personId);
      }
      if (act !== undefined) {
        const { about, job: added } = act;
        await tx.insert(job).values(queued({ ...added, personId, kind: 'act', arguments: about }));
      }
      return result;
    });
  }

  isStillSaid(personId: PersonId, replyId: ReplyId, meaning: MeaningWord): Promise<boolean> {
    return this.alone(personId, async (tx) =>
      isLastSaid(
        (await answerRowsOf(tx, personId)).map((row) => toAnswer(personId, row)),
        replyId,
        meaning,
      ),
    );
  }

  listUndone(personId: PersonId): Promise<readonly UndoneDecision[]> {
    return this.reading(async (tx) => (await actsOf(tx, personId)).undone);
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
    return this.alone(personId, async (tx) => {
      const its = and(
        eq(sending.id, sendId),
        eq(sending.personId, personId),
        eq(sending.jobId, jobId),
        isNull(sending.beganAt),
        isNull(sending.endedAt),
      );
      const [free] = await tx.select(APPROVAL).from(sending).where(its);
      if (free === undefined) return false;
      const running = and(eq(job.id, jobId), eq(job.state, 'running'));
      const [atWork] = await tx.select({ id: job.id }).from(job).where(running);
      if (atWork === undefined) return false;
      const approved = await lettersOf(tx, sendId);
      if (!isYesFor(free, approved, yes)) return false;
      const [kept] = await tx
        .select({ keptBefore: count() })
        .from(letter)
        .where(and(eq(letter.personId, personId), eq(letter.status, 'sent')));
      await tx
        .update(sending)
        .set({ beganAt: at, tries, isOneMore, keptBefore: kept?.keptBefore ?? 0 })
        .where(its);
      const numbers = new Map(approved.map((each) => [letterName(each), each.number]));
      for (const each of yes.letters) {
        const { subject, text, to: recipient } = each;
        await tx
          .update(sendingLetter)
          .set({ state: 'open', recipient, subject, text })
          .where(isLetter(sendId, numbers.get(letterName(each)) ?? 0));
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
    return this.alone(personId, async (tx) => {
      const found = await one(tx, personId, sendId);
      if (found === undefined) return false;
      const hasEnded = found.endedAt !== null;
      const changes = changesAtEnd(await lettersOf(tx, sendId), end, hasEnded);
      if (hasEnded && changes.length === 0) return true;
      if (!hasEnded || found.stopped === 'cut-off') {
        await tx
          .update(sending)
          .set({ ...endedColumns(end), tries: end.tries, isOneMore: end.isOneMore })
          .where(eq(sending.id, sendId));
      }
      await save(tx, personId, found, changes, { sentAt: end.at });
      for (const entry of entries) {
        await tx.insert(auditEvent).values(toRow(entry, this.clock.now()));
      }
      return true;
    });
  }

  listInDoubt(personId: PersonId): Promise<readonly LetterInDoubt[]> {
    return this.reading((tx) => doubtsOf(tx, personId));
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
    return this.alone(personId, async (tx): Promise<AnswerResult> => {
      const found = await one(tx, personId, sendId);
      if (found === undefined) return 'look-again';
      if (await isJobOpen(tx, found.jobId)) return 'on-their-way';
      const answers = decide(await lettersOf(tx, sendId));
      if (answers === undefined) return 'look-again';
      const isClosing = answers.some(({ said }) => said === 'close-anyway');
      if (isClosing && (await actsOf(tx, personId)).isActing) return 'still-telling';
      if (found.endedAt === null) await giveUp(tx, sendId, at, found.beganAt !== null);
      for (const { said, changes } of answers) await save(tx, personId, found, changes, { said });
      if (answers.some(({ changes }) => changes.some(({ state }) => state === 'to-mark'))) {
        const about = { action: 'mark-sent' } as const;
        await tx.insert(job).values(queued({ ...added, personId, kind: 'act', arguments: about }));
      }
      for (const entry of entries) {
        await tx.insert(auditEvent).values(toRow(entry, this.clock.now()));
      }
      return 'answered';
    });
  }

  settle(personId: PersonId, letters: readonly SettledLetter[]): Promise<boolean> {
    return this.alone(personId, async (tx) => {
      let isChanged = false;
      for (const sendId of new Set(letters.map((each) => each.sendId))) {
        const found = await one(tx, personId, sendId);
        if (found === undefined) continue;
        const its = letters.filter((each) => each.sendId === sendId);
        const changes = changesBySettling(await lettersOf(tx, sendId), its);
        if (changes.length === 0) continue;
        await save(tx, personId, found, changes, {});
        isChanged = true;
      }
      return isChanged;
    });
  }

  listAnswered(personId: PersonId): Promise<readonly AnsweredLetter[]> {
    return this.reading(async (tx) => {
      const rows = await tx
        .select(ANSWERED)
        .from(sendingLetter)
        .innerJoin(sending, eq(sending.id, sendingLetter.sendId))
        .where(and(eq(sending.personId, personId), isNotNull(sendingLetter.said)))
        .orderBy(sending.number, sendingLetter.number);
      return rows.map(toAnswered);
    });
  }

  listTries(personId: PersonId, since: Date): Promise<readonly Tries[]> {
    return this.reading(async (tx) => {
      const rows = await tx
        .select()
        .from(sending)
        .where(and(eq(sending.personId, personId), isNotNull(sending.beganAt)))
        .orderBy(sending.number);
      return rows.flatMap((row) => toTries(since, row));
    });
  }

  private read(personId: PersonId, which?: SQL): Promise<StoredSending | undefined> {
    return this.reading(async (tx) => {
      const [row] = await tx
        .select()
        .from(sending)
        .where(and(eq(sending.personId, personId), which))
        .orderBy(desc(sending.number))
        .limit(1);
      if (row === undefined) return undefined;
      const letters = await tx
        .select(LETTER)
        .from(sendingLetter)
        .where(eq(sendingLetter.sendId, row.id))
        .orderBy(sendingLetter.number);
      return toSending(row, letters);
    });
  }

  /** Everything that `work` reads is from the same moment, whatever other processes write. */
  private reading<Result>(work: (tx: Transaction) => Promise<Result>): Promise<Result> {
    return this.db.transaction(work, AT_ONCE);
  }

  /** Changes for one person take turns, so what `work` has read stays true, and the person stays. */
  private alone<Result>(
    personId: PersonId,
    work: (tx: Transaction) => Promise<Result>,
  ): Promise<Result> {
    return this.db.transaction(async (tx) => {
      await lock(tx, personId);
      return work(tx);
    }, COMMITTED);
  }
}

type Row = typeof sending.$inferSelect;

async function one(tx: Transaction, personId: PersonId, sendId: SendId): Promise<Row | undefined> {
  const its = and(eq(sending.id, sendId), eq(sending.personId, personId));
  const [row] = await tx.select().from(sending).where(its);
  return row;
}

const isToGoFirst = and(isNull(sendingLetter.followUp), eq(sendingLetter.part, 'send'));

const isLetter = (sendId: string, number: number): SQL | undefined =>
  and(eq(sendingLetter.sendId, sendId), eq(sendingLetter.number, number));

async function lettersOf(tx: Transaction, sendId: SendId): Promise<LetterOfRow[]> {
  const rows = await tx
    .select(LETTER)
    .from(sendingLetter)
    .where(eq(sendingLetter.sendId, sendId))
    .orderBy(sendingLetter.number);
  return rows.map(toLetterOfRow);
}

async function doubtsOf(tx: Transaction, personId: PersonId): Promise<LetterInDoubt[]> {
  const rows = await tx
    .select({ jobId: sending.jobId, letter: LETTER })
    .from(sendingLetter)
    .innerJoin(sending, eq(sending.id, sendingLetter.sendId))
    .where(and(eq(sending.personId, personId), isInDoubt(sendingLetter.state)))
    .orderBy(sending.number, sendingLetter.number);
  if (rows.length === 0) return [];
  const { requestRef, sendId } = sendingLetter;
  const sends = [...new Set(rows.map((row) => row.letter.sendId))];
  const first = await tx
    .select({ sendId, requestRef })
    .from(sendingLetter)
    .where(and(inArray(sendId, sends), isToGoFirst));
  return toDoubts(rows, first);
}

/** With `and keep it`, no job takes it up before the end of the transaction. One that does so now comes first. */
async function stateOf(
  tx: Transaction,
  jobId: string,
  keeps?: 'and keep it',
): Promise<string | undefined> {
  const asking = tx.select({ state: job.state }).from(job).where(eq(job.id, jobId));
  const [row] = await (keeps === undefined ? asking : asking.for('no key update'));
  return row?.state;
}
const isOpen = (state: string | undefined): boolean => state === 'queued' || state === 'running';
const isJobOpen = async (tx: Transaction, jobId: string): Promise<boolean> =>
  isOpen(await stateOf(tx, jobId));

async function isLetterWaiting(
  tx: Transaction,
  personId: PersonId,
  ref: RequestRef,
): Promise<boolean> {
  const its = and(
    eq(letter.personId, personId),
    eq(letter.status, 'waiting'),
    eq(letter.requestRef, ref),
  );
  return (await tx.select({ number: letter.number }).from(letter).where(its).limit(1)).length > 0;
}

/**
 * Whether a job is open that may tell upstream something, and what those before it have left undone. Both come
 * from one statement: a job can end between two, because that takes no turn.
 */
async function actsOf(
  tx: Transaction,
  personId: PersonId,
): Promise<{ readonly isActing: boolean; readonly undone: readonly UndoneDecision[] }> {
  const { arguments: about, id, state } = job;
  const rows = await tx
    .select({ id, state, arguments: about })
    .from(job)
    .where(and(eq(job.personId, personId), eq(job.kind, 'act')))
    .orderBy(counted(job.sequence), id);
  return {
    isActing: rows.some((each) => each.state === 'queued' || each.state === 'running'),
    undone: undoneDecisions(rows.map((row) => ({ ...row, id: row.id as JobId }))),
  };
}

/** Whatever is in the state of such a letter: what the person said is what counts. */
async function closedOf(tx: Transaction, personId: PersonId): Promise<ClosedLetter[]> {
  const rows = await tx
    .select({ letter: LETTER })
    .from(sendingLetter)
    .innerJoin(sending, eq(sending.id, sendingLetter.sendId))
    .where(and(eq(sending.personId, personId), eq(sendingLetter.said, 'close-anyway')));
  return rows.map((row) => toLetterOfRow(row.letter));
}

async function giveUp(tx: Transaction, sendId: string, at: Date, isBegun: boolean): Promise<void> {
  await tx
    .update(sending)
    .set(endedColumns(cutOff(at, isBegun)))
    .where(eq(sending.id, sendId));
}

async function save(
  tx: Transaction,
  personId: PersonId,
  { id, keptBefore }: Pick<Row, 'id' | 'keptBefore'>,
  changes: readonly StateChange<LetterOfRow>[],
  { said, sentAt }: { readonly said?: Said; readonly sentAt?: Date },
): Promise<void> {
  for (const { letter: its, state } of changes) {
    await tx
      .update(sendingLetter)
      .set({
        state,
        ...(said === undefined ? {} : { said }),
        ...(inDoubt(state) === undefined ? NO_TEXT : {}),
      })
      .where(isLetter(id, its.number));
  }
  const went = changes.flatMap(({ isKept, letter: its }): KeptLetter[] =>
    isKept && its.given !== undefined ? [keptOf(its, its.given, sentAt)] : [],
  );
  const since = and(eq(letter.personId, personId), eq(letter.status, 'sent'));
  const rows =
    went.length === 0
      ? []
      : await tx
          .select()
          .from(letter)
          .where(and(since, gt(letter.number, keptBefore)))
          .orderBy(letter.number);
  const { added, completed } = keepOnce(rows.map(toKeptRow), went);
  for (const { letter: its, row } of completed) {
    await tx
      .update(letter)
      .set({ recipient: its.to ?? null, subject: its.subject ?? null, sentAt: its.sentAt ?? null })
      .where(and(since, eq(letter.number, row.number)));
  }
  await keep(tx, personId, added);
  await giveOtherVersions(tx, personId);
}
