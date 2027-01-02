import {
  asJobId,
  atStep,
  connectedSettings,
  daysBetween,
  firstRound,
  firstStep,
  localTimeIn,
  problemCodeOf,
  stepAfter,
  whatIsDue,
  type AccessService,
  type Clock,
  type HowOften,
  type IdGenerator,
  type KindInARound,
  type LocalTime,
  type LetterInDoubt,
  type Logger,
  type MailboxAsStored,
  type MayInRound,
  type PersonId,
  type PersonRepository,
  type ProblemCode,
  type RecordCheck,
  type Round,
  type ScheduledPerson,
  type ScheduleRepository,
  type Timers,
} from '@unlisted/core';
import { describeError } from '../runner/describe-error.js';

export interface SchedulerParts {
  readonly repository: ScheduleRepository;
  readonly access: Pick<AccessService, 'authorise'>;
  readonly people: Pick<PersonRepository, 'find'>;
  /** Says whether the jobs of a person are stopped. */
  readonly check: Pick<RecordCheck, 'problemOf'>;
  readonly sendings: {
    listInDoubt(personId: PersonId): Promise<readonly Pick<LetterInDoubt, 'state'>[]>;
  };
  readonly mailboxes: {
    listMailConnections(personId: PersonId): Promise<readonly MailboxAsStored[]>;
  };
  /** Whether the removal tool has letters for this place. */
  readonly hasLetters: (place: string) => boolean;
  /** Where the day begins, as for the limit of letters in a day. */
  readonly timeZone: string;
  readonly clock: Clock;
  readonly timers: Timers;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

/** No other wait of the app is as long: tests know this one by its length (`LooksOften`). */
export const LOOK_EVERY_MS = 9_000;
/** For somebody for whom nothing can be done now. To find out costs a look into their folder. */
const LOOK_AGAIN_AFTER_MS = 10 * 60_000;
/** As the jobs have to end. Nothing is left half done by then, because each step is saved at once. */
const STOP_WITHIN_MS = 5_000;
const PROBLEM: ProblemCode = 'JOB-12';

/** Why nothing is done for somebody now. The log uses these words. */
type WaitsFor =
  | 'the owner may not manage the person, or their account is disabled'
  | 'the set-up is not finished'
  | 'there are no letters for the place'
  | 'nobody has said yet whether some letters went'
  | 'the jobs of the person are stopped';

/** Why a round ended before its last step. */
type EndedBecause =
  WaitsFor | 'its job is gone' | 'its day is over' | 'there is nothing more to do';

/**
 * The daily round: for each person, at a minute of their own, the app looks for replies, writes the reminders
 * that are due, and once a week letters to new companies. Nothing goes out: what is written waits for a yes, as
 * after a button was pressed.
 *
 * - One step is one job. The next one is queued only when the one before has ended, and the database keeps
 *   where a round stands. So one that was cut off is not done again on that day, and the next one begins with a look.
 * - At most one job of the schedule is open in the whole app. So nobody who presses a button waits behind the
 *   rounds of others, and when many are due at once, they take turns.
 * - Whoever has an open job is passed over until it has ended.
 * - Who may have what done is looked up here before each step, and again when the job starts.
 *
 * Several processes can each have one on the same database.
 */
export class Scheduler {
  private readonly localTime: (time: Date) => LocalTime;
  private cancel: () => void = () => undefined;
  private running: Promise<void> = Promise.resolve();
  private isStopped = false;
  /** Nobody in here is looked at again before this, by `Timers`. */
  private readonly notBefore = new Map<PersonId, number>();
  /** What the log has said of each person, so that it says it once. */
  private readonly said = new Map<PersonId, string>();
  /** The causes that are in the log since all went well. */
  private readonly logged = new Set<string>();
  /** Those for whom it did not work when it was last tried. */
  private readonly wentWrong = new Set<PersonId>();
  private hasSaidClockIsBehind = false;

  constructor(private readonly parts: SchedulerParts) {
    this.localTime = localTimeIn(parts.timeZone);
  }

  start(): void {
    if (this.isStopped) return;
    this.cancel = this.parts.timers.after(LOOK_EVERY_MS, () => {
      this.running = this.look().finally(() => {
        this.start();
      });
    });
  }

  /** Queues nothing more, and waits for a step that is being saved. Call it before the database is closed. */
  async stop(): Promise<void> {
    this.isStopped = true;
    this.cancel();
    let cancel: () => void = () => undefined;
    const timeUp = new Promise<void>((resolve) => {
      cancel = this.parts.timers.after(STOP_WITHIN_MS, resolve);
    });
    await Promise.race([this.running, timeUp]);
    cancel();
  }

  /** Never fails. What did not work is tried again with the next look. */
  private async look(): Promise<void> {
    const { clock, repository } = this.parts;
    try {
      if (await repository.hasOpenStep()) return;
      const howOften = await repository.howOften();
      const now = this.localTime(clock.now());
      const people = await repository.list();
      this.forgetAllBut(people);
      const states = { isAnyBehind: false };
      for (const person of inTurn(people)) {
        // Read anew each time, because it can change while this waits for the database.
        if (this.hasStopped()) return;
        if (this.isForLater(person.id)) continue;
        if (await this.tryFor(person, now, howOften, states)) return;
      }
      if (!states.isAnyBehind) this.hasSaidClockIsBehind = false;
      if (this.wentWrong.size === 0) this.logged.clear();
    } catch (error) {
      if (this.hasStopped()) return;
      this.warnOnce('The app could not look whose daily round is due. Trying again', error);
    }
  }

  /** True when a job was queued. Something that is wrong with one person holds up nobody else. */
  private async tryFor(
    person: ScheduledPerson,
    now: LocalTime,
    howOften: HowOften,
    states: { isAnyBehind: boolean },
  ): Promise<boolean> {
    const { id: personId } = person;
    try {
      const isQueued = await this.see(person, now, howOften, states);
      this.wentWrong.delete(personId);
      return isQueued;
    } catch (error) {
      this.lookAgainLater(personId);
      this.wentWrong.add(personId);
      this.warnOnce('The daily round of a person could not go on. Trying again', error, {
        personId,
      });
      return false;
    }
  }

  private async see(
    person: ScheduledPerson,
    now: LocalTime,
    howOften: HowOften,
    states: { isAnyBehind: boolean },
  ): Promise<boolean> {
    const { stored } = person;
    if (stored === undefined) {
      await this.save(person, firstRound(this.parts.ids.newId(), now));
      return false;
    }
    if (stored.round.jobId !== undefined) return this.goOn(person, stored.round, now);
    const next = whatIsDue(stored.round, now, howOften);
    if (next.due) return this.begin(person, next.round, now);
    if (next.round !== undefined) await this.save(person, next.round);
    if (daysBetween(stored.round.begunOn, now.day) < 0) {
      states.isAnyBehind = true;
      this.sayClockIsBehind(now);
    }
    return false;
  }

  private async begin(person: ScheduledPerson, round: Round, now: LocalTime): Promise<boolean> {
    if (person.hasOpenJob) return false;
    const may = await this.mayDo(person);
    if (typeof may === 'string') {
      this.lookAgainLater(person.id);
      this.sayOnce(person.id, 'The daily round of a person waits', may);
      return false;
    }
    this.said.delete(person.id);
    return this.saveWith(firstStep(round, now, may), person, round, now);
  }

  private async goOn(person: ScheduledPerson, round: Round, now: LocalTime): Promise<boolean> {
    const { step } = person;
    if (step === undefined) return this.end(person, round, 'its job is gone');
    const { state } = step;
    if (state !== 'done' && state !== 'failed') return false;
    // Whatever it has read is too old by then. The next round begins with a look.
    if (round.begunOn !== now.day) return this.end(person, round, 'its day is over');
    if (person.hasOpenJob) return false;
    const may = await this.mayDo(person);
    if (typeof may === 'string') return this.end(person, round, may);
    const next = stepAfter({ ...step, state }, round, now, may);
    if (next === undefined) return this.end(person, round, 'there is nothing more to do');
    return this.saveWith(next, person, round, now);
  }

  private async end(person: ScheduledPerson, round: Round, because: EndedBecause): Promise<false> {
    const { id: personId, step } = person;
    if (await this.save(person, { ...round, jobId: undefined })) {
      this.parts.logger.info('The daily round of a person is over', {
        personId,
        because,
        ...(step === undefined ? {} : { lastJob: step.id, kind: step.kind, state: step.state }),
      });
    }
    return false;
  }

  /** What may be done, or why nothing can be. */
  private async mayDo({ id, owner }: ScheduledPerson): Promise<MayInRound | WaitsFor> {
    const { access, check, hasLetters, mailboxes, people, sendings } = this.parts;
    // As a user: being an admin gives no right to manage anybody.
    const decision = await access.authorise({ accountId: owner, role: 'user' }, id, 'manage');
    if (!decision.allowed) {
      return 'the owner may not manage the person, or their account is disabled';
    }
    const person = await people.find(id);
    if (person?.profile === undefined || !person.isSetUp) return 'the set-up is not finished';
    if (!hasLetters(person.profile.place)) return 'there are no letters for the place';
    if ((await sendings.listInDoubt(id)).some(({ state }) => state === 'open')) {
      return 'nobody has said yet whether some letters went';
    }
    if ((await check.problemOf(id)) !== undefined) return 'the jobs of the person are stopped';
    // The first one is the mailbox of the person, as for the jobs.
    const [mailbox] = await mailboxes.listMailConnections(id);
    return {
      look: mailbox !== undefined && connectedSettings(mailbox) !== undefined,
      write: person.consent !== undefined,
      remindWithoutLook: mailbox === undefined && person.sendsByHand,
    };
  }

  /** Saves the round together with this job. True when one was queued. */
  private async saveWith(
    kind: KindInARound | undefined,
    person: ScheduledPerson,
    round: Round,
    now: LocalTime,
  ): Promise<boolean> {
    if (kind === undefined) {
      await this.save(person, round);
      return false;
    }
    const { clock, ids, logger } = this.parts;
    const jobId = asJobId(ids.newId());
    const job = { id: jobId, requestedBy: person.owner, createdAt: clock.now(), kind };
    const isSaved = await this.save(person, atStep(round, now, kind, jobId), job);
    if (isSaved) {
      logger.info('The daily round asked for a job', { personId: person.id, jobId, kind });
    }
    return isSaved;
  }

  private save(
    { id, stored }: ScheduledPerson,
    round: Round,
    job?: Parameters<ScheduleRepository['save']>[3],
  ): Promise<boolean> {
    return this.parts.repository.save(id, stored?.version, round, job);
  }

  private hasStopped(): boolean {
    return this.isStopped;
  }

  private isForLater(personId: PersonId): boolean {
    return (this.notBefore.get(personId) ?? 0) > this.parts.timers.now();
  }

  private lookAgainLater(personId: PersonId): void {
    this.notBefore.set(personId, this.parts.timers.now() + LOOK_AGAIN_AFTER_MS);
  }

  /** Nothing is kept of people who are gone. */
  private forgetAllBut(people: readonly ScheduledPerson[]): void {
    const ids = new Set(people.map(({ id }) => id));
    for (const known of [this.notBefore, this.said, this.wentWrong]) {
      for (const id of known.keys()) if (!ids.has(id)) known.delete(id);
    }
  }

  private sayOnce(personId: PersonId, what: string, because: WaitsFor): void {
    if (this.said.get(personId) === because) return;
    this.said.set(personId, because);
    this.parts.logger.info(what, { personId, because });
  }

  private sayClockIsBehind({ day }: LocalTime): void {
    if (this.hasSaidClockIsBehind) return;
    this.hasSaidClockIsBehind = true;
    this.parts.logger.warn(
      'The clock of this computer is behind the last daily round, so nobody has one today. From tomorrow on ' +
        'the rounds go by the clock as it is. Check the clock',
      { problemCode: PROBLEM, today: day },
    );
  }

  /** It is tried again and again, so each cause is in the log only once until all went well. */
  private warnOnce(what: string, error: unknown, about: Readonly<Record<string, string>> = {}) {
    const cause = describeError(error);
    const entry = JSON.stringify([what, about, cause]);
    if (this.logged.has(entry)) return;
    this.logged.add(entry);
    const known = problemCodeOf(error);
    const problemCode = known === 'APP-01' ? PROBLEM : known;
    this.parts.logger.warn(what, { ...about, problemCode, ...cause });
  }
}

/** First the rounds that have begun, then whoever waits for the longest time. */
function inTurn(people: readonly ScheduledPerson[]): readonly ScheduledPerson[] {
  const placeOf = ({ stored }: ScheduledPerson): string => {
    if (stored === undefined) return '0';
    const { begunOn, jobId, minute } = stored.round;
    return jobId === undefined ? `2 ${begunOn} ${String(minute).padStart(4, '0')}` : '1';
  };
  return people
    .map((person) => ({ person, place: placeOf(person) }))
    .sort((a, b) => (a.place < b.place ? -1 : a.place > b.place ? 1 : 0))
    .map(({ person }) => person);
}
