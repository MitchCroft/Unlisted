import {
  UnreadableSendingError,
  asRequestRef,
  calledOff,
  changesAtEnd,
  changesByAnswer,
  changesByList,
  changesBySettling,
  checkAuditEntry,
  cutOff,
  decideAct,
  decideApproval,
  decideMeaning,
  inDoubt,
  isFor,
  isTellingAbout,
  isYesFor,
  keptOf,
  letterName,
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
  AuditRepository,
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
  Person,
  PersonId,
  ReplyId,
  SaidOnPage,
  SameTextBefore,
  SendingBegin,
  SendingEnd,
  SendingLetter,
  SendingRepository,
  SendId,
  SettledLetter,
  StateChange,
  StoredSending,
  Tries,
  UndoneDecision,
  WaitingLetter,
} from '@unlisted/core';
import type { FakeJobRepository } from './fake-job-repository.js';
import type { FakePastedAnswerRepository } from './fake-pasted-answer-repository.js';
import type { FakeReplyRepository } from './fake-reply-repository.js';
import type { FakeRequestRepository } from './fake-request-repository.js';

export interface FakeSendingParts {
  /** Only their `profileVersion` counts here. */
  readonly people: {
    find(personId: PersonId): Promise<Pick<Person, 'profileVersion'> | undefined>;
  };
  readonly jobs: FakeJobRepository;
  readonly requests: FakeRequestRepository;
  readonly audit: Pick<AuditRepository, 'add'>;
  /** Only for a test that pastes an answer. */
  readonly pastedAnswers?: FakePastedAnswerRepository;
  /** Only for a test in which somebody says what an answer means. */
  readonly replies?: FakeReplyRepository;
}

interface Entry {
  sending: StoredSending;
  /** The letters that were given to upstream and are still in doubt, by name. */
  texts: ReadonlyMap<string, WaitingLetter>;
  keptBefore: number;
  isDamaged: boolean;
}

/**
 * Approvals in memory, for tests, together with the fakes of what changes with them. It passes the same
 * contract suite as the real databases (`packages/db/src/sendings`).
 */
export class FakeSendingRepository implements SendingRepository {
  private readonly entries: Entry[] = [];
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly parts: FakeSendingParts) {}

  /** The database deletes the sends of a deleted person. */
  removePerson(personId: PersonId): void {
    const left = this.entries.filter(({ sending }) => sending.personId !== personId);
    this.entries.splice(0, this.entries.length, ...left);
  }

  /** From now on nobody can read what came of the first letter. */
  damage(sendId: SendId): void {
    const entry = this.entries.find(({ sending }) => sending.id === sendId);
    if (entry === undefined) throw new Error('There is no such send');
    entry.isDamaged = true;
  }

  approve(
    approval: Approval,
    job: JobToQueue,
    entry: NewAuditEntry,
    said: SaidOnPage = {},
  ): Promise<ApproveResult> {
    return this.alone(async () => {
      const { audit, jobs, people, requests } = this.parts;
      const { personId } = approval;
      checkAuditEntry(entry);
      const unfinished = this.of(personId).find(({ sending }) => sending.ended === undefined);
      const { closesUnfinished, letters, result } = decideApproval(
        {
          profileVersion: (await people.find(personId))?.profileVersion,
          listVersion: (await requests.load(personId))?.lettersVersion ?? '',
          isAnyInDoubt: this.inDoubt(personId).length > 0,
          closed: this.of(personId).flatMap(({ sending }) =>
            sending.letters.filter(({ said }) => said === 'close-anyway'),
          ),
          isActing: await jobs.hasOpenJobs(personId, 'act'),
          undone: await this.listUndone(personId),
          unfinished: unfinished && { isJobOpen: await this.isJobOpen(unfinished.sending) },
        },
        approval,
        said,
      );
      if (result === 'may-arrive-twice') return { result, letters };
      if (result === 'on-their-way' && unfinished !== undefined) {
        return { result, sendId: unfinished.sending.id };
      }
      if (closesUnfinished && unfinished !== undefined) {
        giveUp(unfinished, approval.approvedAt);
      }
      if (result !== 'approved') return { result } as ApproveResult;
      await jobs.add({
        ...job,
        personId,
        kind: 'send_approved',
        arguments: { approved: approval.fingerprint },
      });
      await audit.add(entry);
      requests.keepBack(personId, remindersLeftOut(approval.letters), approval.approvedAt);
      this.entries.push({
        sending: structuredClone({
          ...approval,
          letters: approval.letters.map((letter) => ({ ...letter, state: 'waits' as const })),
          jobId: job.id,
          beganAt: undefined,
          tries: 0,
          isOneMore: false,
          ended: undefined,
        }),
        texts: new Map(),
        keptBefore: 0,
        isDamaged: false,
      });
      return { result };
    });
  }

  act(
    personId: PersonId,
    about: JobArguments,
    job: JobToQueue,
    answer?: Pick<PastedAnswer, 'ref' | 'text'>,
  ): Promise<ReturnType<typeof decideAct> | SameTextBefore> {
    return this.alone(async () => {
      const { jobs, pastedAnswers, people, requests } = this.parts;
      const unfinished = this.of(personId).find(({ sending }) => sending.ended === undefined);
      const result = decideAct({
        isPersonThere: (await people.find(personId)) !== undefined,
        isSendOpen: unfinished !== undefined && (await this.isJobOpen(unfinished.sending)),
        inDoubt: this.inDoubt(personId).map(({ state }) => state),
      });
      if (result !== 'queued') return result;
      const { createdAt: pastedAt, id: jobId, requestedBy: pastedBy } = job;
      if (answer !== undefined) {
        if (pastedAnswers === undefined) throw new Error('This test has no place for an answer');
        const given = { ...answer, jobId, pastedAt, pastedBy };
        const stored = await pastedAnswers.add(personId, given);
        if (!stored.added) {
          const { because } = stored;
          if (because === 'no-such-person') return because;
          return { result: because, ...(stored.for === undefined ? {} : { for: stored.for }) };
        }
      }
      try {
        await jobs.add({ ...job, personId, kind: 'act', arguments: about });
      } catch (error) {
        // As the database does it: both, or none of them.
        await pastedAnswers?.remove(personId, jobId);
        throw error;
      }
      const leftOut = remindersLeftOutBy(about).map((ref) => asRequestRef(ref));
      requests.keepBack(personId, leftOut, job.createdAt);
      return result;
    });
  }

  sayMeaning(
    personId: PersonId,
    said: MeaningToSave,
    auditEntry: NewAuditEntry,
  ): Promise<MeaningResult> {
    return this.alone(async () => {
      const { audit, jobs, people, replies, requests } = this.parts;
      if (replies === undefined) throw new Error('This test has no replies');
      const { act, at, ref, replyId } = said;
      const answers = replies.answersInTurn(personId, ref);
      const its = answers.find(({ id }) => id === replyId);
      const entry = this.of(personId).find(({ sending }) => sending.ended === undefined);
      const send = entry && (await this.isJobOpen(entry.sending)) ? entry : undefined;
      const running = (await jobs.listInTurn(personId, 'act')).filter(
        ({ state }) => state === 'running',
      );
      const sendJob = send && (await jobs.find(personId, send.sending.jobId));
      const isAnyWaiting = requests.isLetterWaiting(personId, ref);
      const { endsSend, result } = decideMeaning(
        {
          isPersonThere: (await people.find(personId)) !== undefined,
          reply: its && { said: its.said, text: replies.textOf(replyId) },
          last: standingOf(answers).last,
          listVersion: (await requests.load(personId))?.lettersVersion ?? '',
          send: send && {
            isAtWork: sendJob?.state === 'running' || send.sending.beganAt !== undefined,
            hasItsLetter: isAnyWaiting || send.sending.letters.some(isFor(ref)),
          },
          inDoubt: this.inDoubt(personId).map(({ state }) => state),
          isActing: isTellingAbout(
            running.map((job) => job.arguments),
            ref,
          ),
        },
        said,
      );
      if (result !== 'said' && result !== 'same') return result;
      checkAuditEntry(auditEntry);
      if (act !== undefined) {
        await jobs.add({ ...act.job, personId, kind: 'act', arguments: act.about });
      }
      if (endsSend && send !== undefined) send.sending = { ...send.sending, ended: calledOff(at) };
      if (result === 'said') {
        replies.saveMeaning(said);
        await audit.add(auditEntry);
        requests.afterMeaning(personId, isAnyWaiting);
      }
      return result;
    });
  }

  isStillSaid(personId: PersonId, replyId: ReplyId, meaning: MeaningWord): Promise<boolean> {
    return this.alone(() =>
      Promise.resolve(this.parts.replies?.isStillSaid(personId, replyId, meaning) === true),
    );
  }

  async listUndone(personId: PersonId): Promise<readonly UndoneDecision[]> {
    return undoneDecisions(await this.parts.jobs.listInTurn(personId, 'act'));
  }

  find(personId: PersonId, sendId: SendId): Promise<StoredSending | undefined> {
    return this.read(personId, ({ id }) => id === sendId);
  }

  findLast(personId: PersonId): Promise<StoredSending | undefined> {
    return this.read(personId, () => true);
  }

  findByJob(personId: PersonId, jobId: JobId): Promise<StoredSending | undefined> {
    return this.read(personId, (sending) => sending.jobId === jobId);
  }

  begin(
    personId: PersonId,
    sendId: SendId,
    { at, isOneMore, jobId, tries, yes }: SendingBegin,
  ): Promise<boolean> {
    return this.alone(async () => {
      const entry = this.entry(personId, sendId);
      if (entry === undefined) return false;
      const { sending } = entry;
      const job = await this.parts.jobs.find(personId, jobId);
      const mayBegin =
        sending.jobId === jobId &&
        job?.state === 'running' &&
        sending.beganAt === undefined &&
        sending.ended === undefined &&
        isYesFor(sending, sending.letters, yes);
      if (!mayBegin) return false;
      entry.sending = {
        ...sending,
        beganAt: at,
        tries,
        isOneMore,
        letters: sending.letters.map((letter) =>
          letter.part === 'send' ? { ...letter, state: 'open' } : letter,
        ),
      };
      entry.texts = new Map(structuredClone(yes.letters).map((each) => [letterName(each), each]));
      entry.keptBefore = this.parts.requests.countSent(personId);
      return true;
    });
  }

  end(
    personId: PersonId,
    sendId: SendId,
    end: SendingEnd,
    entries: readonly NewAuditEntry[],
  ): Promise<boolean> {
    return this.alone(async () => {
      const entry = this.entry(personId, sendId);
      if (entry === undefined) return false;
      entries.forEach(checkAuditEntry);
      const { sending } = entry;
      const changes = changesAtEnd(sending.letters, end, sending.ended !== undefined);
      if (sending.ended !== undefined && changes.length === 0) return true;
      if (sending.ended === undefined || sending.ended.stopped === 'cut-off') {
        const { isOneMore, outcomes: _outcomes, tries, ...ended } = structuredClone(end);
        entry.sending = { ...sending, tries, isOneMore, ended };
      }
      this.save(entry, changes, end.at);
      for (const each of entries) await this.parts.audit.add(each);
      return true;
    });
  }

  listInDoubt(personId: PersonId): Promise<readonly LetterInDoubt[]> {
    return Promise.resolve(structuredClone(this.inDoubt(personId)));
  }

  listAnswered(personId: PersonId): Promise<readonly AnsweredLetter[]> {
    const answered = this.of(personId).flatMap(({ sending }) =>
      sending.letters.flatMap(({ brokerName, fingerprint, followUp, ref, said }) =>
        said === undefined
          ? []
          : [
              {
                ref,
                ...(followUp === undefined ? {} : { followUp }),
                brokerName,
                fingerprint,
                said,
              },
            ],
      ),
    );
    return Promise.resolve(answered);
  }

  answer(
    personId: PersonId,
    { letters, said, ...about }: Answer,
    job: JobToQueue,
    auditEntry: NewAuditEntry,
  ): Promise<AnswerResult> {
    return this.saveAnswers(personId, about, job, [auditEntry], (stored) => {
      const changes = changesByAnswer(stored, letters, said);
      return changes && [{ said, changes }];
    });
  }

  answerList(
    personId: PersonId,
    { about, ...send }: AnswerToList,
    job: JobToQueue,
    entries: readonly NewAuditEntry[],
  ): Promise<AnswerResult> {
    return this.saveAnswers(personId, send, job, entries, (stored) => changesByList(stored, about));
  }

  private saveAnswers(
    personId: PersonId,
    { at, sendId }: Pick<Answer, 'at' | 'sendId'>,
    job: JobToQueue,
    entries: readonly NewAuditEntry[],
    decide: (
      letters: readonly SendingLetter[],
    ) => readonly AnswerChanges<SendingLetter>[] | undefined,
  ): Promise<AnswerResult> {
    return this.alone(async () => {
      const entry = this.entry(personId, sendId);
      if (entry === undefined) return 'look-again';
      if (await this.isJobOpen(entry.sending)) return 'on-their-way';
      const answers = decide(lettersOf(entry));
      if (answers === undefined) return 'look-again';
      const isTelling = await this.parts.jobs.hasOpenJobs(personId, 'act');
      if (answers.some(({ said }) => said === 'close-anyway') && isTelling) return 'still-telling';
      entries.forEach(checkAuditEntry);
      if (entry.sending.ended === undefined) giveUp(entry, at);
      entry.isDamaged = false;
      for (const { said, changes } of answers) this.save(entry, changes, undefined, said);
      if (answers.some(({ changes }) => changes.some(({ state }) => state === 'to-mark'))) {
        const about = { action: 'mark-sent' } as const;
        await this.parts.jobs.add({ ...job, personId, kind: 'act', arguments: about });
      }
      for (const each of entries) await this.parts.audit.add(each);
      return 'answered';
    });
  }

  settle(personId: PersonId, letters: readonly SettledLetter[]): Promise<boolean> {
    return this.alone(() => {
      let isChanged = false;
      for (const entry of this.of(personId)) {
        const its = letters.filter(({ sendId }) => sendId === entry.sending.id);
        const changes = changesBySettling(lettersOf(entry), its);
        if (changes.length === 0) continue;
        this.save(entry, changes, undefined);
        isChanged = true;
      }
      return Promise.resolve(isChanged);
    });
  }

  listTries(personId: PersonId, since: Date): Promise<readonly Tries[]> {
    return Promise.resolve(
      this.of(personId).flatMap(({ sending: { beganAt, ended, isOneMore, tries } }) =>
        beganAt === undefined || (ended?.at ?? beganAt) < since
          ? []
          : [{ beganAt, endedAt: ended?.at, count: tries, isOneMore }],
      ),
    );
  }

  private save(
    entry: Entry,
    changes: readonly StateChange<SendingLetter>[],
    sentAt: Date | undefined,
    said?: Answer['said'],
  ): void {
    const { personId } = entry.sending;
    const states = new Map(changes.map((each) => [letterName(each.letter), each.state]));
    const kept = changes.flatMap(({ isKept, letter }): KeptLetter[] => {
      const text = entry.texts.get(letterName(letter));
      return isKept && text !== undefined ? [keptOf(letter, text, sentAt)] : [];
    });
    entry.sending = {
      ...entry.sending,
      letters: entry.sending.letters.map((letter) => {
        const state = states.get(letterName(letter));
        if (state === undefined) return letter;
        return { ...letter, state, ...(said === undefined ? {} : { said }) };
      }),
    };
    entry.texts = new Map(
      [...entry.texts].filter(([name]) => {
        const letter = entry.sending.letters.find((each) => letterName(each) === name);
        return letter !== undefined && inDoubt(letter.state) !== undefined;
      }),
    );
    this.parts.requests.afterSend(personId, entry.keptBefore, kept);
  }

  private read(
    personId: PersonId,
    isIt: (sending: StoredSending) => boolean,
  ): Promise<StoredSending | undefined> {
    const entry = this.of(personId).findLast(({ sending }) => isIt(sending));
    if (entry?.isDamaged === true) {
      return Promise.reject(new UnreadableSendingError(personId, 'sending_letter.state'));
    }
    return Promise.resolve(structuredClone(entry?.sending));
  }

  private of(personId: PersonId): Entry[] {
    return this.entries.filter(({ sending }) => sending.personId === personId);
  }

  private entry(personId: PersonId, sendId: SendId): Entry | undefined {
    return this.of(personId).find(({ sending }) => sending.id === sendId);
  }

  private inDoubt(personId: PersonId): readonly LetterInDoubt[] {
    return this.of(personId).flatMap((entry) =>
      lettersOf(entry).flatMap((letter): LetterInDoubt[] => {
        const { part: _part, said: _said, state, ...rest } = letter;
        const doubt = inDoubt(state);
        if (doubt === undefined) return [];
        const text = entry.texts.get(letterName(letter));
        const { id: sendId, jobId } = entry.sending;
        return [
          {
            ...rest,
            sendId,
            jobId,
            state: doubt,
            isWithFirst:
              letter.followUp !== undefined &&
              entry.sending.letters.some(
                ({ followUp, part, ref }) =>
                  ref === letter.ref && followUp === undefined && part === 'send',
              ),
            letter: text && { to: text.to, subject: text.subject, text: text.text },
          },
        ];
      }),
    );
  }

  private async isJobOpen({ jobId, personId }: StoredSending): Promise<boolean> {
    const job = await this.parts.jobs.find(personId, jobId);
    return job?.state === 'queued' || job?.state === 'running';
  }

  /** One after the other, as in a database. */
  private alone<Result>(work: () => Promise<Result>): Promise<Result> {
    const result = this.last.then(work, work);
    this.last = result.catch(() => undefined);
    return result;
  }
}

/** A letter whose state is damaged counts as open. */
const lettersOf = ({ isDamaged, sending }: Entry): readonly SendingLetter[] =>
  sending.letters.map((letter, index) =>
    isDamaged && index === 0 ? { ...letter, state: 'open' } : letter,
  );

function giveUp(entry: Entry, at: Date): void {
  entry.sending = { ...entry.sending, ended: cutOff(at, entry.sending.beganAt !== undefined) };
}
