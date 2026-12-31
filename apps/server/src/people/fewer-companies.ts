import {
  areFewerCompanies,
  chosenCompanies,
  describeError,
  type Actor,
  type Logger,
  type Person,
} from '@unlisted/core';
import type { LetterDecisions } from '../letters/letter-decisions.js';

export interface FewerCompaniesParts {
  readonly letterDecisions: Pick<LetterDecisions, 'takeOutAfterChoice'>;
  readonly logger: Logger;
}

const STILL_SAFE = 'A send looks at the choice first, so no letter goes to them';

/**
 * Has the first letters taken out that wait for companies that are not chosen any more, once a choice for
 * fewer is saved (#501).
 *
 * It never fails, because the choice is saved by then. Nothing goes wrong without the job either: the next
 * send stops before the first letter and says `not-chosen`, and then one press starts the same job.
 */
export class FewerCompanies {
  constructor(private readonly parts: FewerCompaniesParts) {}

  /** `before` is the person as they were before the choice was saved. */
  async start(actor: Actor, before: Person, now: Person): Promise<void> {
    if (!areFewerCompanies(chosenCompanies(now), chosenCompanies(before))) return;
    const { letterDecisions, logger } = this.parts;
    const personId = now.id;
    try {
      const result = await letterDecisions.takeOutAfterChoice(actor, personId);
      if (result === 'not-needed' || result.ok) return;
      logger.info(`Fewer companies were chosen, and no job was started for it. ${STILL_SAFE}`, {
        personId,
        reason: result.reason,
      });
    } catch (error) {
      logger.error(
        `Fewer companies were chosen, and the job for it could not be started. ${STILL_SAFE}`,
        { ...describeError(error), personId },
      );
    }
  }
}
