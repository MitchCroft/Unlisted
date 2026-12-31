import {
  describeError,
  type Actor,
  type FolderDetails,
  type KnownPeople,
  type Logger,
  type Person,
} from '@unlisted/core';
import type { JobStarts } from '../worker/job-starts.js';
import type { KnownPlaces } from './known-places.js';

export interface DetailsHandOverParts {
  readonly jobStarts: Pick<JobStarts, 'add'>;
  readonly folderDetails: Pick<FolderDetails, 'versionIn'>;
  readonly knownPeople: Pick<KnownPeople, 'folderStatus'>;
  readonly places: KnownPlaces;
  readonly logger: Logger;
}

const LATER = 'The next job that writes letters hands them over first';

/**
 * Has the details of a person brought into their folder once they are saved. A job behind one that runs
 * takes the details as they are when it starts, so it does no harm when there are two.
 *
 * It never fails, because the details are saved by then. Nothing goes wrong without the job either: no
 * letter is written before the folder has the newest details (`createWritingHandlers`).
 */
export class DetailsHandOver {
  constructor(private readonly parts: DetailsHandOverParts) {}

  async start(actor: Actor, { id: personId, profile, profileVersion }: Person): Promise<void> {
    const { folderDetails, jobStarts, knownPeople, logger, places } = this.parts;
    // Upstream writes nothing for some places, so there is nothing to do for these people yet (#48).
    if (places.of(profile)?.hasLetters !== true) return;
    try {
      if ((await folderDetails.versionIn(personId)) === profileVersion) return;
      if ((await knownPeople.folderStatus(personId)) !== 'made') {
        logger.warn(
          'Details were saved for somebody who has no folder. No job can work for them until the next ' +
            `start of the app has made it. ${LATER}`,
          { personId },
        );
        return;
      }
      const result = await jobStarts.add(actor, personId, 'update_profile');
      if (result.queued) return;
      logger.info(`Details were saved, and no job was started for them. ${LATER}`, {
        personId,
        reason: result.reason,
      });
    } catch (error) {
      logger.error(`Details were saved, and the job for them could not be started. ${LATER}`, {
        ...describeError(error),
        personId,
      });
    }
  }
}
