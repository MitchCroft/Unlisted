import {
  AccessService,
  asAccountId,
  asJobId,
  asPersonId,
  JOB_KINDS,
  type Happened,
  type Job,
  type JobHandler,
  type JobId,
  type JobResult,
  type JobRepository,
  type MailboxAsStored,
  type PersonId,
  type ScheduleRepository,
} from '@unlisted/core';
import {
  FakeJobRepository,
  FakePersonRepository,
  FakeScheduleRepository,
  FakeTimers,
  RecordingLogger,
  sendingWorld,
} from '@unlisted/testing';
import { JobRunner } from '../runner/job-runner.js';
import { Scheduler, type SchedulerParts } from './scheduler.js';

const { MAIL_SETTINGS, PASSED } = sendingWorld;

export const owner = asAccountId('account-owner');
export const [ann, ben] = [asPersonId('person-ann'), asPersonId('person-ben')];
export const CONNECTED: MailboxAsStored = {
  ...{ settings: MAIL_SETTINGS, secretState: 'stored', lastTest: PASSED },
};
/** Longer than it takes to see that somebody is due, and that the job before has ended. */
export const A_MOMENT = 40_000;
const DONE: JobResult = { outcome: 'done', exitCode: 0 };

/** One queue, one set of people, one clock, and as many processes as a test starts. */
export class ScheduleWorld {
  readonly timers = new FakeTimers();
  readonly logger = new RecordingLogger();
  readonly people = new FakePersonRepository();
  readonly jobs = new FakeJobRepository();
  readonly schedule = new FakeScheduleRepository({ people: this.people, jobs: this.jobs });
  readonly mailboxes = new Map<PersonId, readonly MailboxAsStored[]>();
  readonly inDoubt = new Map<PersonId, 'open' | 'cannot-tell'>();
  readonly onHold = new Set<PersonId>();
  /** Every job that ran, as person and kind. */
  readonly ran: string[] = [];
  readonly raised: { readonly person: PersonId; readonly happened: Happened }[] = [];
  /** How the jobs of a kind end. */
  readonly ends = new Map<Job['kind'], (job: Job) => JobResult | Promise<JobResult>>();
  /** Two jobs of one person at the same time would show here. */
  overlapped = false;
  private readonly busy = new Set<PersonId>();
  private shift: number;
  private ids = 0;

  constructor(start = '2027-03-01T12:00:00Z') {
    this.shift = Date.parse(start);
  }

  readonly clock = { now: (): Date => new Date(this.shift + this.timers.now()) };

  /** With a mailbox, consent and a finished set-up, unless a test says otherwise. */
  async addPerson(
    id: PersonId,
    { consent = true, mailbox = true, setUp = true, place = 'uk', by = owner } = {},
  ): Promise<void> {
    const name = `Made ${id}`;
    await this.people.add({
      ...{ id, owner: by, displayName: name, startingSet: 'all', workContacts: false },
      reviewMode: 'every_batch',
      profile: { name, email: `${id}@example.org`, place },
      consent: undefined,
    });
    if (consent) {
      const given = { givenBy: by, givenAt: this.clock.now(), givenFor: 'self' } as const;
      await this.people.addConsent(id, 1, { ...given, wording: 'Yes' });
    }
    if (setUp) await this.people.noteSetUpFinished(id);
    if (mailbox) this.mailboxes.set(id, [CONNECTED]);
  }

  /** The time on the wall becomes this, without anything running in between: the app was off, or asleep. */
  async goTo(time: string): Promise<void> {
    this.shift = Date.parse(time) - this.timers.now();
    await this.timers.advance(A_MOMENT);
  }

  async press(personId: PersonId, kind: Job['kind'], id: string): Promise<JobId> {
    const jobId = asJobId(id);
    await this.jobs.add({
      ...{ id: jobId, personId, kind, arguments: {} },
      ...{ requestedBy: owner, createdAt: this.clock.now() },
    });
    return jobId;
  }

  startScheduler(
    repository: ScheduleRepository = this.schedule,
    parts: Partial<SchedulerParts> = {},
  ): Scheduler {
    const scheduler = new Scheduler({
      repository,
      ...{ people: this.people, access: new AccessService(this.people) },
      check: {
        problemOf: (id) => Promise.resolve(this.onHold.has(id) ? 'older' : undefined),
      },
      sendings: {
        listInDoubt: (id) => {
          const state = this.inDoubt.get(id);
          return Promise.resolve(state === undefined ? [] : [{ state }]);
        },
      },
      mailboxes: {
        listMailConnections: (id) => Promise.resolve(this.mailboxes.get(id) ?? []),
      },
      hasLetters: (place) => place !== 'elsewhere',
      timeZone: 'Europe/London',
      ...{ clock: this.clock, timers: this.timers, logger: this.logger },
      ids: { newId: () => `drawn-${String((this.ids += 1))}` },
      ...parts,
    });
    scheduler.start();
    return scheduler;
  }

  startRunner(repository: JobRepository = this.jobs): JobRunner {
    const handler: JobHandler = { run: (job) => this.run(job) };
    const runner = new JobRunner({
      repository,
      access: new AccessService(this.people),
      // For all of them, so that one which must not run would be noticed.
      handlers: Object.fromEntries(JOB_KINDS.map((kind) => [kind, handler])),
      events: {
        raise: (person, _job, all) => {
          for (const happened of all) this.raised.push({ person, happened });
          return Promise.resolve();
        },
      },
      ...{ clock: this.clock, timers: this.timers, logger: this.logger },
      ids: { newId: () => `mark-${String((this.ids += 1))}` },
    });
    runner.start();
    return runner;
  }

  private async run(job: Job): Promise<JobResult> {
    if (this.busy.has(job.personId)) this.overlapped = true;
    this.busy.add(job.personId);
    this.ran.push(`${job.personId} ${job.kind}`);
    try {
      return (await this.ends.get(job.kind)?.(job)) ?? DONE;
    } finally {
      this.busy.delete(job.personId);
    }
  }

  /** What ran since the last time that somebody asked. */
  ranSince(): readonly string[] {
    return this.ran.splice(0);
  }

  /** What the log says of the rounds, without the ids. */
  said(): readonly string[] {
    return this.logger.entries.flatMap(({ message, fields }) =>
      /round/i.test(message) ? [[message, fields['because']].filter(Boolean).join(': ')] : [],
    );
  }
}

/** A job that goes on until the test ends it. */
export function untilTold(): { readonly run: () => Promise<JobResult>; readonly end: () => void } {
  let end: () => void = () => undefined;
  const over = new Promise<JobResult>((resolve) => {
    end = () => {
      resolve(DONE);
    };
  });
  return {
    run: () => over,
    end: () => {
      end();
    },
  };
}
