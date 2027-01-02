import {
  USUALLY,
  type HowOften,
  type PersonId,
  type Round,
  type ScheduledPerson,
  type ScheduleRepository,
  type StoredRound,
} from '@unlisted/core';
import type { FakeJobRepository } from './fake-job-repository.js';
import type { FakePersonRepository } from './fake-person-repository.js';

interface FakeScheduleParts {
  readonly people: Pick<FakePersonRepository, 'listSetUp'>;
  readonly jobs: FakeJobRepository;
}

/**
 * The daily rounds in memory, for tests. It sees the same people and jobs as the fakes that it gets, and passes
 * the same contract suite as the real databases (`packages/db/src/schedule`). Several schedulers can share one,
 * as processes share a database.
 */
export class FakeScheduleRepository implements ScheduleRepository {
  private readonly rounds = new Map<PersonId, StoredRound>();
  private often: HowOften = USUALLY;

  constructor(private readonly parts: FakeScheduleParts) {}

  /** As an admin chose it. */
  choose(howOften: HowOften): this {
    this.often = howOften;
    return this;
  }

  /** What is stored for somebody, as a test wants to look at it or to begin with. */
  roundOf(personId: PersonId): Round | undefined {
    return this.rounds.get(personId)?.round;
  }

  howOften(): Promise<HowOften> {
    return Promise.resolve(this.often);
  }

  hasOpenStep(): Promise<boolean> {
    return Promise.resolve(this.parts.jobs.hasOpenOfSchedule());
  }

  async list(): Promise<readonly ScheduledPerson[]> {
    const { jobs, people } = this.parts;
    return Promise.all(
      people.listSetUp().map(async ({ id, owner }) => {
        const stored = structuredClone(this.rounds.get(id));
        const jobId = stored?.round.jobId;
        const step = jobId === undefined ? undefined : await jobs.find(id, jobId);
        return {
          ...{ id, owner, stored },
          step: step && {
            ...{ id: step.id, kind: step.kind, state: step.state, failure: step.failure },
          },
          hasOpenJob: await jobs.hasOpenJobs(id),
        };
      }),
    );
  }

  async save(
    personId: PersonId,
    basedOn: number | undefined,
    round: Round,
    job?: Parameters<ScheduleRepository['save']>[3],
  ): Promise<boolean> {
    const { jobs, people } = this.parts;
    const hasOpenJob = await jobs.hasOpenJobs(personId);
    if (!people.listSetUp().some(({ id }) => id === personId)) return false;
    if (this.rounds.get(personId)?.version !== basedOn) return false;
    if (job !== undefined && (hasOpenJob || jobs.hasOpenOfSchedule())) return false;
    // Before anything waits, so that nobody else gets in between.
    this.rounds.set(personId, { round: structuredClone(round), version: (basedOn ?? 0) + 1 });
    if (job !== undefined) await jobs.add({ ...job, personId, arguments: {}, origin: 'schedule' });
    return true;
  }
}
