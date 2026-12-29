import type { Logger } from '../ports/logger.js';
import type { PersonFolders } from '../ports/person-folders.js';
import type { PersonRepository } from '../ports/person-repository.js';

export class NewPersonFolders {
  constructor(
    protected readonly repository: Pick<PersonRepository, 'listWithoutFolder'>,
    protected readonly folders: PersonFolders,
    protected readonly logger: Logger,
  ) {}

  makeMissing(): Promise<void> {
    return Promise.resolve();
  }
}
