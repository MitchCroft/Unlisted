import type * as fs from 'node:fs/promises';
import {
  access,
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { inspect } from 'node:util';
import { asPersonId, type PersonFolderError, type PersonFolderProblem } from '@unlisted/core';
import { FakeKnownPeople } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiskPersonFolders } from './disk-person-folders.js';
import { alice, bob, NOT_AN_ID, refusal } from './person-folders-contract.js';
import { createDiskHarness, type DiskHarness } from './test-support.js';

// The real functions, except that a test can change what one says or make it fail. Real permissions
// and owners will not do: root is not bound by the first, only root can change the second, and these
// tests run as root in some containers and as another user in CI.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    access: vi.fn(actual.access),
    chmod: vi.fn(actual.chmod),
    lstat: vi.fn(actual.lstat),
    mkdir: vi.fn(actual.mkdir),
  };
});
const { lstat: realLstat } = await vi.importActual<typeof fs>('node:fs/promises');

const me = process.geteuid?.() ?? 0;
const somebodyElse = me + 1;

let people: FakeKnownPeople;
let disk: DiskHarness;
let folders: DiskPersonFolders;
/** The three folders that lead to Alice's data, from the outside in. */
let dataRoot: string;
let everybody: string;
let hers: string;

beforeEach(async () => {
  people = new FakeKnownPeople();
  disk = await createDiskHarness(people);
  ({ folders, dataRoot } = disk);
  everybody = join(dataRoot, 'people');
  hers = join(everybody, alice);
  await folders.setUp();
  people.add(alice, bob);
});

afterEach(async () => {
  for (const mocked of [access, chmod, lstat, mkdir]) vi.mocked(mocked).mockReset();
  await disk.close();
});

/** Also checks that the error gives away neither a path nor an id. */
async function refused(
  attempt: Promise<unknown>,
  problem: PersonFolderProblem,
): Promise<PersonFolderError> {
  const error = await refusal(attempt, problem);
  const everything = inspect(error, { showHidden: true, depth: null });
  for (const secret of [disk.outside, dataRoot, alice, bob]) {
    expect(everything).not.toContain(secret);
  }
  return error;
}

/** Puts a disk with other settings in place of the harness's own. */
function openedAs(options: { dataRoot?: string; userId?: number | undefined }): DiskPersonFolders {
  return new DiskPersonFolders({ dataRoot, people, userId: me, ...options });
}

/** All of the mode, so that a set-group-id bit would show as well. */
const mode = async (path: string): Promise<number> => (await stat(path)).mode & 0o7777;

/** Changes what the system says about these paths. */
function pretend(changes: Record<string, Partial<Record<'uid' | 'mode', number>>>): void {
  vi.mocked(lstat).mockImplementation(async (asked) =>
    Object.assign(await realLstat(asked), changes[String(asked)]),
  );
}

/** An error of the system, which repeats the path in its message and in a field. */
function systemError(code: string, path: string): Error {
  return Object.assign(new Error(`${code}: made up for this test, '${path}'`), { code, path });
}

describe('[isolation-rule-1] making a person folder', () => {
  describe.each([0o000, 0o022, 0o277])('with a umask of 0o%o', (umask) => {
    let before: number;
    beforeEach(() => {
      before = process.umask(umask);
    });
    afterEach(() => {
      process.umask(before);
    });

    it('gives access to the owner only', async () => {
      await rm(everybody, { recursive: true });
      await new DiskPersonFolders({
        dataRoot,
        people: new FakeKnownPeople(),
        userId: me,
      }).setUp();
      await folders.create(alice);
      expect(await mode(everybody)).toBe(0o700);
      expect(await mode(hers)).toBe(0o700);
    });
  });

  it('gives access to the owner only where the disk passes a group on to new folders', async () => {
    await chmod(everybody, 0o2700);
    await folders.create(alice);
    expect(await mode(hers)).toBe(0o700);
  });

  it('makes the folder exactly at DATA_ROOT/people/<id>, and nothing else', async () => {
    await folders.create(alice);
    expect(await readdir(dataRoot)).toEqual(['people']);
    expect(await readdir(everybody)).toEqual([alice]);
    expect(await readdir(hers)).toEqual([]);
  });

  it('never makes DATA_ROOT itself', async () => {
    const wrong = join(disk.outside, 'wrong');
    const elsewhere = new DiskPersonFolders({
      dataRoot: wrong,
      people: new FakeKnownPeople(),
      userId: me,
    });
    await refused(elsewhere.setUp(), 'no-data');
    expect(await readdir(disk.outside)).toEqual(['data']);
  });

  it('leaves what a person has alone when asked for a second folder', async () => {
    await folders.create(alice);
    await writeFile(join(hers, 'state.json'), '{}');
    await refused(folders.create(alice), 'already-there');
    expect(await readFile(join(hers, 'state.json'), 'utf8')).toBe('{}');
  });

  it('leaves nothing behind when the disk is full', async () => {
    vi.mocked(mkdir).mockRejectedValueOnce(systemError('ENOSPC', hers));
    const error = await refused(folders.create(alice), 'disk');
    expect(error.message).toContain('ENOSPC');
    expect(await readdir(everybody)).toEqual([]);
    await folders.create(alice);
  });

  it('leaves nothing behind when the disk does not keep permissions', async () => {
    pretend({ [hers]: { mode: 0o040777 } });
    await refused(folders.create(alice), 'unsafe');
    expect(await readdir(everybody)).toEqual([]);
  });

  it('does not take a link for a folder that it can make', async () => {
    await folders.create(bob);
    await symlink(join(everybody, bob), hers);
    await refused(folders.create(alice), 'already-there');
    await refused(folders.open(alice), 'unsafe');
  });
});

describe('[isolation-rule-1] who gets a folder', () => {
  // Without a DATA_ROOT, a look at the disk would be refused as 'no-data'.
  const noDisk = (): DiskPersonFolders => openedAs({ dataRoot: join(disk.outside, 'wrong') });

  it.each(NOT_AN_ID)('refuses %s before it asks the database or the disk', async (_what, value) => {
    const includes = vi.spyOn(people, 'includes');
    await refused(noDisk().create(asPersonId(value)), 'unknown-person');
    await refused(noDisk().open(asPersonId(value)), 'unknown-person');
    expect(includes).not.toHaveBeenCalled();
  });

  it('refuses a person the database does not know before it looks at the disk', async () => {
    const carol = asPersonId('5b2e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');
    await refused(noDisk().create(carol), 'unknown-person');
    await refused(noDisk().open(carol), 'unknown-person');
    await refused(noDisk().open(alice), 'no-data');
  });

  it('refuses when the database cannot answer', async () => {
    await folders.create(alice);
    const broken = new Error('The database does not answer');
    vi.spyOn(people, 'includes').mockRejectedValue(broken);
    vi.spyOn(people, 'isEmpty').mockRejectedValue(broken);
    await expect(folders.open(alice)).rejects.toBe(broken);
    await expect(folders.create(bob)).rejects.toBe(broken);
    await rm(everybody, { recursive: true });
    await expect(folders.setUp()).rejects.toBe(broken);
    expect(await readdir(dataRoot)).toEqual([]);
  });
});

describe('[isolation-rule-1] the path given to a job', () => {
  beforeEach(async () => {
    await folders.create(alice);
  });

  /** Every folder on the way is a real one. */
  async function expectNoLinks(path: string): Promise<void> {
    expect(isAbsolute(path)).toBe(true);
    for (let part = path; part !== dirname(part); part = dirname(part)) {
      expect((await lstat(part)).isDirectory()).toBe(true);
    }
  }

  it('has no links when DATA_ROOT is one', async () => {
    const link = join(disk.outside, 'link');
    await symlink(dataRoot, link);
    const path = await openedAs({ dataRoot: link }).open(alice);
    expect(path).toBe(hers);
    await expectNoLinks(path);
  });

  it('has no links when there is one above DATA_ROOT', async () => {
    const link = join(disk.outside, 'link');
    await symlink(disk.outside, link);
    const path = await openedAs({ dataRoot: join(link, 'data') }).open(alice);
    expect(path).toBe(hers);
    await expectNoLinks(path);
  });

  it('is absolute when DATA_ROOT is not', async () => {
    const path = await openedAs({ dataRoot: relative(process.cwd(), dataRoot) }).open(alice);
    expect(path).toBe(await realpath(hers));
    await expectNoLinks(path);
  });
});

describe('[isolation-rule-1] opening a person folder', () => {
  beforeEach(async () => {
    await folders.create(alice);
    await folders.create(bob);
    await folders.open(alice);
  });

  it("refuses a link, also one to another person's folder", async () => {
    await rm(hers, { recursive: true });
    await symlink(join(everybody, bob), hers);
    const error = await refused(folders.open(alice), 'unsafe');
    expect(error.message).toContain('is a link or a file');
    await expect(folders.open(bob)).resolves.toBe(join(everybody, bob));
  });

  it('refuses a link that leads nowhere, and does not make what it leads to', async () => {
    await rm(hers, { recursive: true });
    await symlink(join(disk.outside, 'nowhere'), hers);
    await refused(folders.open(alice), 'unsafe');
    expect(await readdir(disk.outside)).toEqual(['data']);
  });

  it('refuses a link in place of the folder that holds all the others', async () => {
    const moved = join(disk.outside, 'moved');
    await mkdir(moved, { mode: 0o700 });
    await mkdir(join(moved, alice), { mode: 0o700 });
    await rm(everybody, { recursive: true });
    await symlink(moved, everybody);
    await refused(folders.open(alice), 'unsafe');
    await refused(folders.create(bob), 'unsafe');
    await refused(folders.setUp(), 'unsafe');
    expect(await readdir(moved)).toEqual([alice]);
  });

  it('refuses a file', async () => {
    await rm(hers, { recursive: true });
    await writeFile(hers, '');
    await refused(folders.open(alice), 'unsafe');
  });

  describe.each([
    ["the person's folder", () => hers],
    ['the folder that holds all the others', () => everybody],
    ['DATA_ROOT', () => dataRoot],
  ])('when it is about %s', (_what, path) => {
    it.each([0o720, 0o702])('refuses one that others can change (0o%o)', async (loose) => {
      await chmod(path(), loose);
      await refused(folders.open(alice), 'unsafe');
      expect(await mode(path())).toBe(loose);
    });

    it('refuses one that belongs to another user', async () => {
      pretend({ [path()]: { uid: somebodyElse } });
      await refused(folders.open(alice), 'unsafe');
    });

    it('does not take a failure to look for a missing folder', async () => {
      vi.mocked(lstat).mockImplementation((asked) =>
        asked === path() ? Promise.reject(systemError('EIO', path())) : realLstat(asked),
      );
      const error = await refused(folders.open(alice), 'disk');
      expect(error.message).toContain('EIO');
    });
  });

  it('accepts a DATA_ROOT that belongs to root and that others can read, and leaves it so', async () => {
    const mine = { uid: somebodyElse };
    pretend({ [dataRoot]: { uid: 0 }, [everybody]: mine, [hers]: mine });
    const notRoot = openedAs({ userId: somebodyElse });
    await expect(notRoot.open(alice)).resolves.toBe(hers);
    expect(await mode(dataRoot)).toBe(0o755);
  });

  it('accepts nothing below DATA_ROOT that belongs to root', async () => {
    pretend({ [dataRoot]: { uid: 0 }, [everybody]: { uid: 0 }, [hers]: { uid: 0 } });
    const notRoot = openedAs({ userId: somebodyElse });
    await refused(notRoot.open(alice), 'unsafe');
  });

  it('takes away what others can read, for example after a restore', async () => {
    await chmod(everybody, 0o755);
    await chmod(hers, 0o755);
    await expect(folders.open(alice)).resolves.toBe(hers);
    expect(await mode(everybody)).toBe(0o700);
    expect(await mode(hers)).toBe(0o700);
  });

  it('refuses one that others can still read afterwards', async () => {
    await chmod(hers, 0o755);
    vi.mocked(chmod).mockResolvedValue(undefined);
    await refused(folders.open(alice), 'unsafe');
  });

  it('opens a folder whose making was cut off before its permissions were set', async () => {
    await chmod(hers, 0o000);
    await expect(folders.open(alice)).resolves.toBe(hers);
    expect(await mode(hers)).toBe(0o700);
  });

  it('refuses one on a disk that has become read-only', async () => {
    vi.mocked(access).mockRejectedValueOnce(systemError('EROFS', hers));
    const error = await refused(folders.open(alice), 'disk');
    expect(error.message).toContain('EROFS');
  });

  it('refuses everything on a system without file owners', async () => {
    const onWindows = openedAs({ userId: undefined });
    const error = await refused(onWindows.setUp(), 'unsafe');
    expect(error.message).toContain('Windows');
    await refused(onWindows.create(alice), 'unsafe');
    await refused(onWindows.open(alice), 'unsafe');
  });
});
