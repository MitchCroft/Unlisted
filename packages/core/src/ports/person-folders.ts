import type { PersonId } from '../ids.js';

/**
 * The folder that holds everything upstream knows about one person: who was written to, when, and
 * what they answered (docs/design.md, isolation rule 1). To upstream an empty folder is a new person,
 * and it writes to every broker again. So each person gets a folder once, from `create`. One that is
 * gone stays gone until somebody restores it.
 *
 * Every method throws a `PersonFolderError` when it refuses, and passes on the database's own error
 * when that cannot answer.
 */
export interface PersonFolders {
  /**
   * Makes the folder that all the others go in. Call it at every start. Once anybody has had a folder
   * it makes nothing, and refuses if that folder is not there.
   */
  setUp(): Promise<void>;
  /**
   * Looks whether the folder that all the others go in is there, can be changed by the app, and by nobody
   * else. It makes nothing, and asks the database nothing. Refuses as `open` does.
   */
  check(): Promise<void>;
  /**
   * Makes the folder of a new person, who must be saved in the database by then, and records that
   * there is one. Refuses a person who had one before, also when it is gone. After any other failure,
   * or a call that was cut off, call it again: it goes on from there.
   */
  create(personId: PersonId): Promise<void>;
  /**
   * The absolute path of a person's folder, without symbolic links. Never makes a folder, and refuses
   * until `create` has finished. Ask again for each job, because this is also the check that the
   * folder is still there and safe to use.
   */
  open(personId: PersonId, options?: OpenFolderOptions): Promise<string>;
  /** Where the folder belongs, to tell an admin. It does not look whether it is there. */
  placeOf(personId: PersonId): string;
}

export interface OpenFolderOptions {
  /**
   * For another look during the same piece of work, which must not wait for the database: everything on
   * the disk is checked as always, and the database is not asked whether the folder was made. It said so
   * when the work began, and that does not change. For a person whose folder this process has not opened
   * before, the database is asked all the same.
   */
  readonly again?: boolean;
}

export type FolderStatus =
  /** The database does not have this person. */
  | 'unknown-person'
  /** The person is there, and no folder has been recorded. */
  | 'never-made'
  /** A folder has been recorded. It may be gone since. */
  | 'made';

/**
 * What person folders ask the database, and the one fact they store in it. An implementation of
 * `PersonFolders` does both by itself, so no caller can forget.
 *
 * The order makes a crash harmless: the folder is made, then recorded, and not opened before that.
 * Without the record nothing was sent from the folder, so it is safe to make it (again). With the
 * record something may have been, so an empty folder in its place would be wrong.
 *
 * The exception is a record that was lost later, for example by restoring an older database. Then the
 * folder may hold a record of letters, so `create` keeps everything in a folder that is there. If the
 * folder is gone as well, nothing shows that the person had one: they get an empty one, and brokers are
 * written to again.
 */
export interface KnownPeople {
  folderStatus(personId: PersonId): Promise<FolderStatus>;
  /**
   * Records that the person's folder was made. It is saved for good when this returns, and nothing
   * ever takes it back. Harmless when it was recorded before. Fails when the person is not there.
   */
  recordFolder(personId: PersonId): Promise<void>;
  /** Whether a folder is recorded for anybody at all. */
  hasAnyFolder(): Promise<boolean>;
}

export type PersonFolderProblem =
  /** The database does not know the person, or the id is not a uuid as the app writes them. */
  | 'unknown-person'
  /** Only from `open`: `create` has not finished yet. Call it. */
  | 'never-made'
  /** Only from `create`: the person had a folder before. `open` tells whether it is still there. */
  | 'already-made'
  /** Nobody's folder is there: the disk is not mounted, `DATA_ROOT` is wrong, or `setUp` never ran. */
  | 'no-data'
  /** The person's folder was made, and it is gone. It has to be restored. */
  | 'missing'
  /** A link or a file in place of a folder, or a folder that other users own or can change. */
  | 'unsafe'
  /** The system refused, for example because the disk is full or read-only. */
  | 'disk';

/**
 * Why a person's folder cannot be used. The message is for the operator. It names neither the person
 * nor the path, which holds the person's id, and there is no `cause`, because the system's own
 * errors repeat the path.
 */
export class PersonFolderError extends Error {
  constructor(
    readonly problem: PersonFolderProblem,
    message: string,
    /**
     * `everybody` when the trouble is with a folder that all share. A full or read-only disk can show
     * at one person's folder first. The others are then refused in their turn.
     */
    readonly affects: 'this-person' | 'everybody',
  ) {
    super(message);
    this.name = 'PersonFolderError';
  }
}
