import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PersonFolders, PersonId, RecordSizes } from '@unlisted/core';
import { LARGEST_RECORD, STATE_FILE, unlessMissing } from './state-file.js';

/** Asks the disk for the size of each `state.json`. It opens none, so it costs next to nothing. */
export class StateFileSizes implements RecordSizes {
  readonly limitBytes = LARGEST_RECORD;

  constructor(private readonly folders: Pick<PersonFolders, 'open'>) {}

  async sizeOf(personId: PersonId): Promise<number | undefined> {
    // The database is asked at most once for each person, and a job has always asked it before.
    const home = await this.folders.open(personId, { again: true });
    const found = await unlessMissing(lstat(join(home, STATE_FILE)));
    // What is no file is for whoever reads the record to refuse.
    return found?.isFile() === true ? found.size : undefined;
  }
}
