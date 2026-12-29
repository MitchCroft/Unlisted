import type { Stats } from 'node:fs';
import { access, chmod, constants, lstat, mkdir, realpath, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PersonFolderError,
  type KnownPeople,
  type PersonFolders,
  type PersonId,
} from '@unlisted/core';

export interface DiskPersonFoldersOptions {
  /** The setting `DATA_ROOT`. */
  readonly dataRoot: string;
  readonly people: KnownPeople;
  /** The user the app runs as, from `process.geteuid`. Windows has none, so there every method refuses. */
  readonly userId: number | undefined;
}

/**
 * An id as `RandomUuidGenerator` writes it. The other ways to write the same uuid, such as capitals,
 * are refused: each would lead to another folder, and that one would be empty.
 */
const PERSON_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const ROOT_USER = 0;
const OWNER_ONLY = 0o700;
/** The right to change a folder, for its group and for everybody else. Upstream refuses it too. */
const OTHERS_CAN_CHANGE = 0o022;

const PERSON_FOLDER = "The person's folder";
const PEOPLE_FOLDER = 'The folder "people" in DATA_ROOT';

/**
 * Folders on the server's own disk, at `DATA_ROOT/people/<id>`.
 *
 * Each call looks from the outside in: at `DATA_ROOT`, at `people`, then at the person's folder. Once
 * only the app's user can change a folder, nobody else can swap what is in it, so the answer still
 * holds when the path is used. The folders above `DATA_ROOT` are the operator's to protect.
 */
export class DiskPersonFolders implements PersonFolders {
  constructor(private readonly options: DiskPersonFoldersOptions) {}

  async setUp(): Promise<void> {
    const people = join(await this.findDataRoot(), 'people');
    if (await this.isThere(people, PEOPLE_FOLDER)) return;
    if (await this.options.people.hasAnyFolder()) throw noData();
    await this.make(people, PEOPLE_FOLDER);
  }

  async create(personId: PersonId): Promise<void> {
    if (!(await this.make(await this.locate(personId), PERSON_FOLDER))) {
      throw new PersonFolderError('already-made', 'The person has a folder already', 'this-person');
    }
  }

  async open(personId: PersonId): Promise<string> {
    const folder = await this.locate(personId);
    if (!(await this.isThere(folder, PERSON_FOLDER))) {
      throw new PersonFolderError('missing', `${PERSON_FOLDER} is not there`, 'this-person');
    }
    try {
      // Fails on a read-only disk, where upstream could send a letter but not record it.
      await access(folder, constants.W_OK);
    } catch (error) {
      throw refusedBySystem(PERSON_FOLDER, error);
    }
    return folder;
  }

  /** Where the person's folder belongs. Looks at everything around it, but not at the folder. */
  private async locate(personId: PersonId): Promise<string> {
    if (!PERSON_ID.test(personId)) {
      throw new PersonFolderError(
        'unknown-person',
        'This is not the id of a person',
        'this-person',
      );
    }
    if ((await this.options.people.folderStatus(personId)) === 'unknown-person') {
      throw new PersonFolderError(
        'unknown-person',
        'The database does not know this person',
        'this-person',
      );
    }
    const people = join(await this.findDataRoot(), 'people');
    if (!(await this.isThere(people, PEOPLE_FOLDER))) throw noData();
    return join(people, personId);
  }

  /**
   * The real path of `DATA_ROOT`, which may be a link or lie behind one. Root may own it, as it owns
   * a newly mounted disk. Who may read it is up to the operator.
   */
  private async findDataRoot(): Promise<string> {
    const { dataRoot, userId } = this.options;
    if (userId === undefined) {
      throw unsafe('DATA_ROOT', 'is on a system that does not say who owns it, such as Windows');
    }
    let path: string;
    try {
      path = await realpath(dataRoot);
    } catch (error) {
      if (codeOf(error) === 'ENOENT') throw noData();
      throw refusedBySystem('DATA_ROOT', error);
    }
    const found = await look(path, 'DATA_ROOT');
    if (found === undefined) throw noData();
    refuseUnsafe(found, 'DATA_ROOT', [userId, ROOT_USER]);
    return path;
  }

  /**
   * Whether there is a folder at a path that must be the app's own. Throws when what is there cannot
   * be trusted. A folder that others can only read holds nothing false, so it is made private.
   */
  private async isThere(path: string, what: string): Promise<boolean> {
    const found = await look(path, what);
    if (found === undefined) return false;
    refuseUnsafe(found, what, [this.options.userId]);
    if (isPrivate(found)) return true;
    try {
      await chmod(path, OWNER_ONLY);
    } catch (error) {
      throw refusedBySystem(what, error);
    }
    const changed = await look(path, what);
    if (changed === undefined || !isPrivate(changed)) {
      throw unsafe(what, 'is on a disk that does not keep file permissions');
    }
    return true;
  }

  /** False when something is there already. A folder that cannot be made private is taken away again. */
  private async make(path: string, what: string): Promise<boolean> {
    try {
      // One step, so that only one of two callers at once makes it.
      await mkdir(path, OWNER_ONLY);
    } catch (error) {
      if (codeOf(error) === 'EEXIST') return false;
      throw refusedBySystem(what, error);
    }
    try {
      // The mode that was asked for is not always the one it got: a umask can take rights away, and
      // the folder above can pass a set-group-id bit on.
      await this.isThere(path, what);
    } catch (error) {
      await rmdir(path).catch(() => undefined);
      throw error;
    }
    return true;
  }
}

/** What is at a path itself, not what it links to. Undefined when there is nothing. */
async function look(path: string, what: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined;
    throw refusedBySystem(what, error);
  }
}

function refuseUnsafe(found: Stats, what: string, owners: readonly (number | undefined)[]): void {
  if (!found.isDirectory()) throw unsafe(what, 'is a link or a file, and not a folder');
  if (!owners.includes(found.uid)) {
    throw unsafe(what, 'belongs to another user than the one that the app runs as');
  }
  if ((found.mode & OTHERS_CAN_CHANGE) !== 0) {
    throw unsafe(
      what,
      'can be changed by others: only its owner may have the right to write to it',
    );
  }
}

function isPrivate(found: Stats): boolean {
  return (found.mode & 0o7777) === OWNER_ONLY;
}

function noData(): PersonFolderError {
  return new PersonFolderError(
    'no-data',
    `${PEOPLE_FOLDER} is not there. Check that DATA_ROOT is right and that its disk is mounted`,
    'everybody',
  );
}

function unsafe(what: string, why: string): PersonFolderError {
  return new PersonFolderError('unsafe', `${what} ${why}`, 'everybody');
}

/** Repeats only the code: the message of the system's error holds the path. */
function refusedBySystem(what: string, error: unknown): PersonFolderError {
  return new PersonFolderError(
    'disk',
    `${what} cannot be used (${codeOf(error) ?? 'unknown'})`,
    'everybody',
  );
}

function codeOf(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}
