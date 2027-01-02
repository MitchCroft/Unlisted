import { describeError } from '../errors/describe-error.js';
import type { PersonId } from '../ids.js';
import type { Logger } from '../ports/logger.js';
import type { PersonRepository } from '../ports/person-repository.js';
import type { PersonProfile } from '../ports/upstream.js';

/**
 * A newer removal tool can have a place of its own for somebody who chose, for example, "another US state", and then
 * puts them there by itself. This does the same in the database, so that both say the same place, and somebody who
 * changes their name later is not stopped by a place that their address does not fit any more.
 *
 * Call it at every start, before the first request and the first job. Nobody is asked again: the person lives where
 * they did, and agreed to letters that say so. What waits to be sent keeps its words, and is not written again.
 */
export class PlacesInUse {
  constructor(
    private readonly repository: Pick<
      PersonRepository,
      'find' | 'listWithFolder' | 'listWithoutFolder' | 'putInPlace'
    >,
    /** The place that the removal tool uses for these details. */
    private readonly placeInUse: (details: PersonProfile) => string,
    private readonly logger: Logger,
  ) {}

  /** Throws only the error of a database that cannot say who is there. */
  async follow(): Promise<void> {
    const withFolder = await this.repository.listWithFolder();
    const everybody = [
      ...withFolder.map(({ id }) => id),
      ...(await this.repository.listWithoutFolder()),
    ];
    let people = 0;
    for (const personId of everybody) {
      try {
        if (await this.followFor(personId)) people += 1;
      } catch (error) {
        // The others need it all the same. Until the next start this one can only have to choose the place by hand.
        this.logger.warn(
          'The place of a person could not be compared with the one that the removal tool uses',
          { personId, ...describeError(error) },
        );
      }
    }
    if (people > 0) {
      this.logger.info(
        'This version has a place of its own for where some people live, and uses it for them now',
        { people },
      );
    }
  }

  private async followFor(personId: PersonId): Promise<boolean> {
    const { profile, profileVersion } = (await this.repository.find(personId)) ?? {};
    if (profile === undefined || profileVersion === undefined) return false;
    const place = this.placeInUse(profile);
    if (place === profile.place) return false;
    return this.repository.putInPlace(personId, profileVersion, place);
  }
}
