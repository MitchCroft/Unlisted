import type { PersonId } from '../ids.js';
import type { Logger } from '../ports/logger.js';
import type { RequestRepository } from '../ports/request-repository.js';
import type { ProblemCode } from '../problems/problems.js';
import type { KeptBack } from './kept-back.js';

export interface KeptBackRemindersParts {
  readonly repository: Pick<RequestRepository, 'listKeptBack'>;
  readonly logger: Logger;
}

const PROBLEM_CODE: ProblemCode = 'JOB-10';

/**
 * Which reminders of a person must not go. Writing, sending and the pages all ask here, so they agree, and
 * the log says it when what is stored about that is damaged.
 */
export class KeptBackReminders {
  /** Those for whom the log says so since it last was whole, so that it is there once and not for each page. */
  private readonly logged = new Set<PersonId>();

  constructor(private readonly parts: KeptBackRemindersParts) {}

  /** Throws only the errors of the database. Whoever asks before a send must not go on then. */
  async of(personId: PersonId): Promise<KeptBack> {
    const kept = await this.parts.repository.listKeptBack(personId);
    if (kept.damaged.length === 0) this.logged.delete(personId);
    else if (!this.logged.has(personId)) {
      this.logged.add(personId);
      this.parts.logger.error(
        'Nobody can tell which reminders of a person were set aside, because what is stored about that is ' +
          'damaged. None of their reminders goes until somebody undoes that for a company',
        { personId, problemCode: PROBLEM_CODE, places: kept.damaged },
      );
    }
    return kept;
  }
}
