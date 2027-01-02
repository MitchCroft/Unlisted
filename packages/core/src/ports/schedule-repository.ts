import type { AccountId, PersonId } from '../ids.js';
import type { Job } from '../jobs/job.js';
import type { HowOften } from '../schedule/how-often.js';
import type { KindInARound, Round } from '../schedule/round.js';
import type { JobToQueue } from './sending-repository.js';

/** A round as it is stored. */
export interface StoredRound {
  readonly round: Round;
  /** Another number after each change. */
  readonly version: number;
}

/** Somebody whose set-up is finished. */
export interface ScheduledPerson {
  readonly id: PersonId;
  readonly owner: AccountId;
  /** Undefined for somebody whom the schedule has not seen yet, and when what is stored is damaged. */
  readonly stored: StoredRound | undefined;
  /** The job that the round is at. Undefined when it is at none, or when that job is gone. */
  readonly step: Pick<Job, 'id' | 'kind' | 'state' | 'failure'> | undefined;
  /** Any job of theirs waits or runs, whoever asked for it. */
  readonly hasOpenJob: boolean;
}

/**
 * When the daily round of each person comes, and where it stands. It does not say who is due: `whatIsDue` does.
 *
 * At most one job of the schedule is open at any time in the whole app, whatever process asks: the database
 * itself refuses a second one. So whoever presses a button never waits behind the rounds of others.
 */
export interface ScheduleRepository {
  /** The usual one when nobody chose, and when what is stored is damaged. */
  howOften(): Promise<HowOften>;
  /** Whether a job of the schedule waits or runs, whoever it is for. */
  hasOpenStep(): Promise<boolean>;
  /** Everybody whose set-up is finished, in the order of their ids. Without those whose id or owner is damaged. */
  list(): Promise<readonly ScheduledPerson[]>;
  /**
   * Saves the round in place of the one that has this version, and queues the job with it in the same step.
   * `basedOn` is undefined for somebody who has none that can be read.
   *
   * False, with nothing changed, when somebody else was faster, when the person is gone, and when a job comes
   * with it while another one of the schedule or of the person is open.
   */
  save(
    personId: PersonId,
    basedOn: number | undefined,
    round: Round,
    job?: JobToQueue & { readonly kind: KindInARound },
  ): Promise<boolean>;
}
