import type { PersonId } from '../ids.js';

/**
 * The folder that holds everything upstream knows about one person: who was written to, when, and
 * what they answered (docs/design.md, isolation rule 1). To upstream an empty folder is a new person,
 * and it writes to every broker again. So a folder is made once, by `create`. Nothing else makes one,
 * and one that is gone stays gone until somebody puts it back.
 *
 * Every method throws a `PersonFolderError` when it refuses. `create` and `open` ask the database for
 * the person first, and pass on its error when it cannot answer.
 */
export interface PersonFolders {
  /**
   * Makes the folder that all the others go in. Call it at every start, before anybody is added: once
   * the database knows somebody it makes nothing, and refuses if that folder is not there.
   */
  setUp(): Promise<void>;
  /**
   * Makes the folder of a new person, who must be saved in the database by then. Refuses if there is
   * one already, for example because an earlier call was cut off. Then `open` gives it.
   */
  create(personId: PersonId): Promise<void>;
  /**
   * The absolute path of a person's folder, without symbolic links. Never makes a folder. Ask again
   * for each job, because this is also the check that the folder is still there and safe to use.
   */
  open(personId: PersonId): Promise<string>;
}

/** What person folders ask the database. An implementation asks by itself, so no caller can forget. */
export interface KnownPeople {
  includes(personId: PersonId): Promise<boolean>;
  /** Whether there is nobody at all, as in a new installation. */
  isEmpty(): Promise<boolean>;
}

export type PersonFolderProblem =
  /** The database does not know the person, or the id is not a uuid as the app writes them. */
  | 'unknown-person'
  /** Nobody's folder is there: the disk is not mounted, `DATA_ROOT` is wrong, or `setUp` never ran. */
  | 'no-data'
  /** The other folders are there, but not this person's. */
  | 'missing'
  /** Only from `create`: the person has a folder already. */
  | 'already-there'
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
  ) {
    super(message);
    this.name = 'PersonFolderError';
  }
}
