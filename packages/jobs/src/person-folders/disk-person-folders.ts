import type { Stats } from 'node:fs';
import { access, chmod, constants, lstat, mkdir, open, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  PersonFolderError,
  type KnownPeople,
  type OpenFolderOptions,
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

/** One of the three folders on the way to a person's data, as the errors speak of it. */
interface Level {
  readonly name: string;
  readonly affects: PersonFolderError['affects'];
}
const DATA_ROOT: Level = { name: 'DATA_ROOT', affects: 'everybody' };
const PEOPLE: Level = { name: 'The folder "people" in DATA_ROOT', affects: 'everybody' };
const PERSON: Level = { name: "The person's folder", affects: 'this-person' };

/**
 * Folders on the server's own disk, at `DATA_ROOT/people/<id>`.
 *
 * Each call looks from the outside in: at `DATA_ROOT`, at `people`, then at the person's folder. Once
 * only the app's user can change a folder, nobody else can swap what is in it, so the answer still
 * holds when the path is used. The folders above `DATA_ROOT` are the operator's to protect.
 */
export class DiskPersonFolders implements PersonFolders {
  /** Whose folder was made, by the last answer of the database. */
  private readonly made = new Set<PersonId>();

  constructor(private readonly options: DiskPersonFoldersOptions) {}

  async setUp(): Promise<void> {
    const people = join(await this.findDataRoot(), 'people');
    if (await this.isThere(people, PEOPLE)) return;
    if (await this.options.people.hasAnyFolder()) throw noData();
    await this.make(people, PEOPLE);
  }

  async check(): Promise<void> {
    await refuseUnlessWritable(await this.findPeople(), PEOPLE);
  }

  async create(personId: PersonId): Promise<void> {
    if ((await this.folderStatus(personId)) === 'made') {
      throw new PersonFolderError(
        'already-made',
        'This person had a folder before and does not get a second one. If it is gone, restore it ' +
          'from a backup',
        PERSON.affects,
      );
    }
    await this.make(await this.locate(personId), PERSON);
    await this.options.people.recordFolder(personId);
  }

  async open(personId: PersonId, { again = false }: OpenFolderOptions = {}): Promise<string> {
    const isKnown = again && this.made.has(personId);
    if (!isKnown && (await this.folderStatus(personId)) === 'never-made') {
      throw new PersonFolderError(
        'never-made',
        'The folder of this person has not been made yet',
        PERSON.affects,
      );
    }
    const folder = await this.locate(personId);
    if (!(await this.isThere(folder, PERSON))) {
      throw new PersonFolderError(
        'missing',
        `${PERSON.name} is gone. If the disk with the data is mounted, restore the folder from a ` +
          'backup. Do not make an empty one: every broker would be written to again',
        PERSON.affects,
      );
    }
    // Upstream could send a letter there but not record it.
    await refuseUnlessWritable(folder, PERSON);
    return folder;
  }

  placeOf(personId: PersonId): string {
    return join(this.options.dataRoot, 'people', personId);
  }

  /** Asked before anything on the disk is looked at. */
  private async folderStatus(personId: PersonId): Promise<'never-made' | 'made'> {
    if (!PERSON_ID.test(personId)) throw unknownPerson('This is not the id of a person');
    const status = await this.options.people.folderStatus(personId);
    if (status === 'made') this.made.add(personId);
    else this.made.delete(personId);
    if (status === 'unknown-person') throw unknownPerson('The database does not know this person');
    return status;
  }

  /** Where the person's folder belongs. Looks at everything around it, but not at the folder. */
  private async locate(personId: PersonId): Promise<string> {
    return join(await this.findPeople(), personId);
  }

  private async findPeople(): Promise<string> {
    const people = join(await this.findDataRoot(), 'people');
    if (!(await this.isThere(people, PEOPLE))) throw noData();
    return people;
  }

  /**
   * The real path of `DATA_ROOT`, which may be a link or lie behind one. Root may own it, as it owns
   * a newly mounted disk. Who may read it is up to the operator.
   */
  private async findDataRoot(): Promise<string> {
    const { dataRoot, userId } = this.options;
    if (userId === undefined) {
      throw unsafe(DATA_ROOT, 'is on a system that does not say who owns it, such as Windows');
    }
    let path: string;
    try {
      path = await realpath(dataRoot);
    } catch (error) {
      if (codeOf(error) === 'ENOENT') throw noData();
      throw refusedBySystem(DATA_ROOT, error);
    }
    const found = await look(path, DATA_ROOT);
    if (found === undefined) throw noData();
    refuseUnsafe(found, DATA_ROOT, [userId, ROOT_USER]);
    return path;
  }

  /**
   * Whether there is a folder at a path that must be the app's own. Throws when what is there cannot
   * be trusted. A folder that others can only read holds nothing false, so it is made private.
   */
  private async isThere(path: string, level: Level): Promise<boolean> {
    const found = await look(path, level);
    if (found === undefined) return false;
    refuseUnsafe(found, level, [this.options.userId]);
    if (isPrivate(found)) return true;
    try {
      await chmod(path, OWNER_ONLY);
    } catch (error) {
      throw refusedBySystem(level, error);
    }
    const changed = await look(path, level);
    if (changed === undefined || !isPrivate(changed)) {
      throw unsafe(level, 'is on a disk that does not keep file permissions');
    }
    return true;
  }

  /**
   * Makes a folder that is not recorded. One that is there already is mostly what an earlier call
   * left, or another one at the same time. It is taken over, and never removed or emptied: that other
   * call may already have recorded it, and after restoring an older database it can be full of letters.
   */
  private async make(path: string, level: Level): Promise<void> {
    try {
      await mkdir(path, OWNER_ONLY);
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw refusedBySystem(level, error);
    }
    // Also for a new one, whose mode is not always what was asked for: a umask can take rights away,
    // and the folder above can pass a set-group-id bit on.
    if (!(await this.isThere(path, level))) throw unsafe(level, 'was removed while it was made');
    await flushToDisk(dirname(path), level);
  }
}

/**
 * Waits until what was made in a folder would survive a power cut. A record of a folder that the disk
 * then forgets would look like a loss.
 */
async function flushToDisk(folder: string, level: Level): Promise<void> {
  try {
    const handle = await open(folder);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    // Some network drives cannot do this for a folder. They are then as safe as they can be.
    if (codeOf(error) !== 'EINVAL') throw refusedBySystem(level, error);
  }
}

/** Also refuses on a disk that is read-only. */
async function refuseUnlessWritable(folder: string, level: Level): Promise<void> {
  try {
    await access(folder, constants.W_OK);
  } catch (error) {
    throw refusedBySystem(level, error);
  }
}

/** What is at a path itself, not what it links to. Undefined when there is nothing. */
async function look(path: string, level: Level): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined;
    throw refusedBySystem(level, error);
  }
}

function refuseUnsafe(found: Stats, level: Level, owners: readonly (number | undefined)[]): void {
  if (!found.isDirectory()) throw unsafe(level, 'is a link or a file, and not a folder');
  if (!owners.includes(found.uid)) {
    throw unsafe(level, 'belongs to another user than the one that the app runs as');
  }
  if ((found.mode & OTHERS_CAN_CHANGE) !== 0) {
    throw unsafe(
      level,
      'can be changed by others: only its owner may have the right to write to it',
    );
  }
}

function isPrivate(found: Stats): boolean {
  return (found.mode & 0o7777) === OWNER_ONLY;
}

function unknownPerson(message: string): PersonFolderError {
  return new PersonFolderError('unknown-person', message, PERSON.affects);
}

function noData(): PersonFolderError {
  return new PersonFolderError(
    'no-data',
    `${PEOPLE.name} is not there. Check that DATA_ROOT is right and that its disk is mounted`,
    PEOPLE.affects,
  );
}

function unsafe({ name, affects }: Level, why: string): PersonFolderError {
  return new PersonFolderError('unsafe', `${name} ${why}`, affects);
}

/** Repeats only the code: the message of the system's error holds the path. */
function refusedBySystem({ name, affects }: Level, error: unknown): PersonFolderError {
  const code = codeOf(error) ?? 'unknown';
  return new PersonFolderError('disk', `${name} cannot be used (${code})`, affects);
}

function codeOf(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}
