import {
  whatToPrepare,
  type KeptBackReminders,
  type FolderDetails,
  type Job,
  type JobHandler,
  type JobHold,
  type JobKind,
  type JobResult,
  type Logger,
  type OpenQuestions,
  type Person,
  type PersonProfile,
  type PersonRepository,
  type RemindersWait,
} from '@unlisted/core';
import type { LettersSoFar } from './letters-so-far.js';
import type { WritingGateway } from './writing-gateway.js';

export interface JobHandlerParts {
  readonly people: Pick<PersonRepository, 'find'>;
  readonly folderDetails: FolderDetails;
  /** Has no way to send a letter or to look into a mailbox. */
  readonly gateway: Pick<WritingGateway, 'setProfile' | 'prepare'>;
  /** Knows the letters of which nobody can say whether they went. */
  readonly questions: Pick<OpenQuestions, 'mayHaveGone'>;
  readonly remindersWait: Pick<RemindersWait, 'of'>;
  readonly keptBackReminders: Pick<KeptBackReminders, 'of'>;
  /** For the page that waits for the letters. */
  readonly lettersSoFar: Pick<LettersSoFar, 'countFor'>;
  readonly logger: Logger;
}

export type WritingKind = Extract<JobKind, 'update_profile' | 'prepare'>;

/**
 * The jobs that write: they hand over the details of a person, and write letters, which then wait. None of
 * them sends one. That is `SendApproved`.
 */
export function createWritingHandlers(
  parts: JobHandlerParts,
): Readonly<Record<WritingKind, JobHandler>> {
  const jobs = new WritingJobs(parts);
  return {
    update_profile: { run: (job, hold) => jobs.updateProfile(job, hold) },
    prepare: { run: (job, hold) => jobs.prepare(job, hold) },
  };
}

const DONE: JobResult = { outcome: 'done' };
/** The log has the reason: from here, or from the runner when the job was told to stop. */
const FAILED: JobResult = { outcome: 'failed' };
const NO_DETAILS: JobResult = { outcome: 'failed', failure: 'no-details' };

type PersonWithDetails = Person & { readonly profile: PersonProfile };

/** All that is thrown here is for the runner, which logs it with the id of the job. */
class WritingJobs {
  constructor(private readonly parts: JobHandlerParts) {}

  async updateProfile(job: Job, hold: JobHold): Promise<JobResult> {
    const person = await this.findPerson(job);
    if ('outcome' in person) return person;
    return (await this.handOver(person, hold)) ? DONE : FAILED;
  }

  async prepare(job: Job, hold: JobHold): Promise<JobResult> {
    const { folderDetails, gateway, keptBackReminders, logger, questions, remindersWait } =
      this.parts;
    let person = await this.findPerson(job);
    if ('outcome' in person) return person;
    // No other job of this person runs, so it stays as it is until this one is over.
    const mayHaveGone = await questions.mayHaveGone(person.id);
    // An `update_profile` job that failed has left the old details there, and new letters would get them.
    if ((await folderDetails.versionIn(person.id)) !== person.profileVersion) {
      if (mayHaveGone.length > 0) {
        // Upstream would write them again, and nobody could tell any more which of the two went.
        logger.warn(
          'Letters were not written: the details of the person changed, and they have to say first ' +
            'whether some letters with the old ones went',
          { jobId: job.id, letters: mayHaveGone.length },
        );
        return { outcome: 'failed', failure: 'letters-in-doubt' };
      }
      if (!(await this.handOver(person, hold))) return FAILED;
      // That can take minutes. Going back to fewer companies in between counts at once.
      person = await this.findPerson(job);
      if ('outcome' in person) return person;
    }
    const mustWait = await remindersWait.of(person.id);
    // As late as it can be: who undoes it from now on finds the reminder written the next time.
    const keptBack = await keptBackReminders.of(person.id);
    if (!(await hold.confirm())) return FAILED;
    const what = whatToPrepare(person, job.arguments, mayHaveGone, mustWait, keptBack);
    const { notTakenOut, ...counts } = await gateway.prepare(
      person.id,
      what,
      hold.stop,
      this.parts.lettersSoFar.countFor(job.id),
    );
    logger.info('Wrote letters. They wait until somebody has looked at them', {
      jobId: job.id,
      ...counts,
      notTakenOut: notTakenOut.length,
      // The last look for replies failed, so nobody knows whether a company has answered.
      ...(mustWait ? { remindersWait: true } : {}),
    });
    return DONE;
  }

  /** False when the job has to end. Whatever goes wrong, nobody then takes the old details for the new. */
  private async handOver(person: PersonWithDetails, hold: JobHold): Promise<boolean> {
    const { folderDetails, gateway } = this.parts;
    await folderDetails.noteVersion(person.id, undefined);
    if (!(await hold.confirm())) return false;
    await gateway.setProfile(person.id, person.profile, hold.stop);
    await folderDetails.noteVersion(person.id, person.profileVersion);
    return true;
  }

  /** Or how the job ends without them. */
  private async findPerson({ id, kind, personId }: Job): Promise<PersonWithDetails | JobResult> {
    const person = await this.parts.people.find(personId);
    if (person?.profile !== undefined) return { ...person, profile: person.profile };
    const why =
      person === undefined
        ? 'the person is not in the app any more'
        : 'nobody has filled in the details of the person yet';
    this.parts.logger.warn(`A job cannot be done: ${why}`, { jobId: id, kind });
    return person === undefined ? FAILED : NO_DETAILS;
  }
}
