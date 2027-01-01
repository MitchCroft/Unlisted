import { isSameText, wordsOf } from '@unlisted/core';
import type {
  Job,
  JobId,
  PastedAnswer,
  PastedAnswerRepository,
  PersonId,
  RequestRef,
} from '@unlisted/core';

interface Waiting extends PastedAnswer {
  readonly personId: PersonId;
}
interface Given {
  readonly personId: PersonId;
  readonly ref: RequestRef;
  readonly words: string;
  readonly repliesBefore: number;
  readonly isDone: boolean;
}

/**
 * Pasted answers in memory, for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/replies`). `people` are those who are in the database; left out, it is anybody.
 */
export class FakePastedAnswerRepository implements PastedAnswerRepository {
  private readonly given = new Map<string, Given>();
  private waiting: Waiting[] = [];

  constructor(
    private readonly jobs: {
      find(personId: PersonId, jobId: JobId): Promise<Pick<Job, 'state'> | undefined>;
    },
    private readonly people?: ReadonlySet<PersonId>,
  ) {}

  /** The texts that are here, which the real ones keep in their table. */
  get texts(): readonly string[] {
    return this.waiting.map(({ text }) => text);
  }

  /** The database deletes all of it with the person. */
  removePerson(personId: PersonId): void {
    this.waiting = this.waiting.filter((each) => each.personId !== personId);
    for (const [mark, its] of this.given) if (its.personId === personId) this.given.delete(mark);
  }

  /** For `FakeSendingRepository.act`, which adds the job, and for tests without one. */
  async add(
    personId: PersonId,
    answer: PastedAnswer,
  ): Promise<
    | { readonly added: true }
    | { readonly added: false; readonly because: 'no-such-person' }
    | { readonly added: false; readonly because: 'same-text'; readonly for?: JobId }
  > {
    if (this.people?.has(personId) === false) return { added: false, because: 'no-such-person' };
    if (this.given.get(markOf(personId, answer))?.isDone === true) {
      return { added: false, because: 'same-text' };
    }
    const same = this.waiting.filter(
      (each) =>
        each.personId === personId && each.ref === answer.ref && isSameText(each.text, answer.text),
    );
    for (const { jobId } of same) {
      if (await this.isOpen(personId, jobId)) {
        return { added: false, because: 'same-text', for: jobId };
      }
    }
    this.waiting.push({ ...answer, personId });
    return { added: true };
  }

  refFor(personId: PersonId, jobId: JobId): Promise<RequestRef | undefined> {
    return Promise.resolve(this.of(personId, jobId)?.ref);
  }

  take(
    personId: PersonId,
    jobId: JobId,
    repliesBefore: number,
  ): ReturnType<PastedAnswerRepository['take']> {
    const its = this.of(personId, jobId);
    if (its === undefined) return Promise.resolve(undefined);
    this.waiting = this.waiting.filter((each) => each !== its);
    const mark = markOf(personId, its);
    if (this.given.has(mark)) return Promise.resolve('same-text');
    const { ref, text } = its;
    this.given.set(mark, { personId, ref, words: wordsOf(text), repliesBefore, isDone: false });
    return Promise.resolve({ text, mark });
  }

  listHandedOver(
    personId: PersonId,
    refs: readonly RequestRef[],
  ): ReturnType<PastedAnswerRepository['listHandedOver']> {
    return Promise.resolve(
      [...this.given]
        .filter(([, its]) => its.personId === personId && !its.isDone && refs.includes(its.ref))
        .map(([mark, { ref, repliesBefore }]) => ({ mark, ref, repliesBefore })),
    );
  }

  note(personId: PersonId, mark: string, isRecorded: boolean): Promise<void> {
    const its = this.given.get(mark);
    if (its?.personId !== personId) return Promise.resolve();
    if (isRecorded) this.given.set(mark, { ...its, isDone: true });
    else this.given.delete(mark);
    return Promise.resolve();
  }

  remove(personId: PersonId, jobId: JobId): Promise<void> {
    const its = this.of(personId, jobId);
    this.waiting = this.waiting.filter((each) => each !== its);
    return Promise.resolve();
  }

  async removeLeft(): Promise<number> {
    const left: Waiting[] = [];
    for (const each of this.waiting) {
      if (!(await this.isOpen(each.personId, each.jobId))) left.push(each);
    }
    this.waiting = this.waiting.filter((each) => !left.includes(each));
    return left.length;
  }

  private async isOpen(personId: PersonId, jobId: JobId): Promise<boolean> {
    const state = (await this.jobs.find(personId, jobId))?.state;
    return state === 'queued' || state === 'running';
  }

  private of(personId: PersonId, jobId: JobId): Waiting | undefined {
    return this.waiting.find((each) => each.personId === personId && each.jobId === jobId);
  }
}

const markOf = (personId: PersonId, { ref, text }: Pick<PastedAnswer, 'ref' | 'text'>): string =>
  JSON.stringify([personId, ref, wordsOf(text)]);
