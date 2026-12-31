import { describeError } from '../errors/describe-error.js';
import { newEvent } from '../events/events.js';
import { asEventId, type JobId, type PersonId } from '../ids.js';
import type { OutsideMessages } from '../notify/outside-messages.js';
import type { Clock } from '../ports/clock.js';
import type { EventRepository } from '../ports/event-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';

/** Whom `RecordCheck` tells that the work for a person stops, and that it goes on. */
export interface Holds {
  /** This job was refused, or is the last one. Never throws, so the job ends as it would without this. */
  stopped(personId: PersonId, jobId: JobId): Promise<void>;
  /** The next time that the work stops is another one. Throws the errors of the database. */
  over(personId: PersonId): Promise<void>;
}

export interface HoldMessagesParts {
  readonly repository: Pick<EventRepository, 'add' | 'admins' | 'endHold' | 'holdOf'>;
  readonly outside: Pick<OutsideMessages, 'send'>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

/**
 * Tells each admin once that the work for a person is on hold, however many jobs are refused until it is
 * settled. Whether they were told is in the database, so a restart changes nothing. While they were not,
 * because there is no admin or the message could not be saved, each refused job tries it again.
 */
export class HoldMessages implements Holds {
  private readonly telling = new Map<PersonId, Promise<void>>();

  constructor(private readonly parts: HoldMessagesParts) {}

  /** For two at the same time, the admins are told once. */
  stopped(personId: PersonId, jobId: JobId): Promise<void> {
    const before = this.telling.get(personId);
    if (before !== undefined) return before;
    const work = this.tell(personId, jobId).finally(() => this.telling.delete(personId));
    this.telling.set(personId, work);
    return work;
  }

  private async tell(personId: PersonId, jobId: JobId): Promise<void> {
    const { clock, ids, logger, outside, repository } = this.parts;
    try {
      if ((await repository.holdOf(personId)) !== undefined) return;
      const admins = await repository.admins();
      if (admins.length === 0) {
        logger.error('The work for a person is on hold, and there is no admin who can be told', {
          personId,
          problemCode: 'RECORD-02',
        });
        return;
      }
      const event = newEvent('work_on_hold', personId, clock.now());
      const added = await repository.add(
        { ...event, id: asEventId(ids.newId()), jobId },
        admins.map(({ accountId }) => accountId),
      );
      if (added?.isNew === true) outside.send({ ...event, id: added.id }, admins);
    } catch (error) {
      logger.error(
        'The admins could not be told that the work for a person is on hold. The next job for them ' +
          'tries it again',
        { personId, ...describeError(error), problemCode: 'RECORD-02' },
      );
    }
  }

  over(personId: PersonId): Promise<void> {
    return this.parts.repository.endHold(personId);
  }
}
