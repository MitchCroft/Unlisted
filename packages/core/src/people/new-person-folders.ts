import { describeError } from '../errors/describe-error.js';
import type { Logger } from '../ports/logger.js';
import { PersonFolderError, type PersonFolders } from '../ports/person-folders.js';
import type { PersonRepository } from '../ports/person-repository.js';
import { makeFolderOnce } from './person-folder.js';

/**
 * Finishes the people whom the app was adding when it stopped: they are saved, and have no folder yet.
 * Call it at every start, after `PersonFolders.setUp`. It never removes anybody. Nothing is sent for a
 * person without a folder, so it is safe to go on when it could not make one.
 */
export class NewPersonFolders {
  constructor(
    private readonly repository: Pick<PersonRepository, 'listWithoutFolder'>,
    private readonly folders: PersonFolders,
    private readonly logger: Logger,
  ) {}

  /** Throws only the error of a database that cannot say who is new. */
  async makeMissing(): Promise<void> {
    const waiting = await this.repository.listWithoutFolder();
    let made = 0;
    for (const [index, personId] of waiting.entries()) {
      try {
        if (await makeFolderOnce(this.folders, personId)) made += 1;
      } catch (error) {
        const everybody = error instanceof PersonFolderError && error.affects === 'everybody';
        this.logger.error(
          'The folders of new people could not be made. Nothing is sent for them. ' +
            'The app tries again at the next start',
          { people: everybody ? waiting.length - index : 1, ...describeError(error) },
        );
        if (everybody) break;
      }
    }
    if (made > 0) {
      this.logger.info('Made the folders of people who were being added when the app stopped', {
        people: made,
      });
    }
  }
}
