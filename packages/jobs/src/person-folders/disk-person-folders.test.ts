import type * as fs from 'node:fs/promises';
import {
  access,
  chmod,
  constants,
  lstat,
  mkdir,
  open,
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
import { alice, bob, carol, NOT_AN_ID, refusal } from './person-folders-contract.js';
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
    open: vi.fn(actual.open),
  };
});
const {
  access: realAccess,
  lstat: realLstat,
  mkdir: realMkdir,
  open: realOpen,
} = await vi.importActual<typeof fs>('node:fs/promises');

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
  for (const mocked of [access, chmod, lstat, mkdir, open]) vi.mocked(mocked).mockReset();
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

async function expectNoRecord(): Promise<void> {
  expect(await people.folderStatus(alice)).toBe('never-made');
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
  describe.each([
    ['000', 0o000],
    ['022', 0o022],
    ['277', 0o277],
  ])('with a umask of %s', (_umask, umask) => {
    let before: number;
    beforeEach(() => {
      before = process.umask(umask);
    });
    afterEach(() => {
      process.umask(before);
    });

    it('gives access to the owner only', async () => {
      await rm(everybody, { recursive: true });
      await folders.setUp();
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
    await refused(openedAs({ dataRoot: join(disk.outside, 'wrong') }).setUp(), 'no-data');
    expect(await readdir(disk.outside)).toEqual(['data']);
  });

  it('leaves what a person has alone when asked for a second folder', async () => {
    await folders.create(alice);
    await writeFile(join(hers, 'state.json'), '{}');
    await refused(folders.create(alice), 'already-made');
    expect(await readFile(join(hers, 'state.json'), 'utf8')).toBe('{}');
  });

  it('records nothing when the disk is full, and can be asked again', async () => {
    vi.mocked(mkdir).mockRejectedValueOnce(systemError('ENOSPC', hers));
    const error = await refused(folders.create(alice), 'disk');
    expect(error.message).toContain('ENOSPC');
    await expectNoRecord();
    await folders.create(alice);
    await expect(folders.open(alice)).resolves.toBe(hers);
  });

  it('records nothing when the disk does not keep permissions', async () => {
    pretend({ [hers]: { mode: 0o040777 } });
    await refused(folders.create(alice), 'unsafe');
    await expectNoRecord();
  });

  it('makes nothing when the disk goes away just before', async () => {
    vi.mocked(mkdir).mockImplementationOnce(async (path, options) => {
      await rm(everybody, { recursive: true });
      return realMkdir(path, options);
    });
    const error = await refused(folders.create(alice), 'disk');
    expect(error.message).toContain('ENOENT');
    expect(await readdir(dataRoot)).toEqual([]);
    await expectNoRecord();
  });

  it('records nothing when the folder is gone at once', async () => {
    vi.mocked(lstat).mockImplementation((asked) =>
      asked === hers ? Promise.reject(systemError('ENOENT', hers)) : realLstat(asked),
    );
    await refused(folders.create(alice), 'unsafe');
    await expectNoRecord();
  });

  it.each([
    ['a link to the folder of another person', () => symlink(join(everybody, bob), hers)],
    ['a file', () => writeFile(hers, '')],
  ])('does not take %s for a folder that was made before', async (_what, put) => {
    await folders.create(bob);
    await put();
    await refused(folders.create(alice), 'unsafe');
    await expectNoRecord();
  });

  it('goes on with a folder whose permissions were not set yet', async () => {
    await mkdir(hers, { mode: 0o000 });
    await folders.create(alice);
    expect(await mode(hers)).toBe(0o700);
  });

  describe('before it records the folder', () => {
    /** The folders that were written to the disk so far. */
    let flushed: unknown[];
    beforeEach(() => {
      flushed = [];
      vi.mocked(open).mockImplementation(async (path, ...rest) => {
        const handle = await realOpen(path, ...rest);
        const sync = handle.sync.bind(handle);
        handle.sync = async () => {
          await sync();
          flushed.push(path);
        };
        return handle;
      });
    });

    // Otherwise a power cut could keep the record and lose the folder, which then looks like a loss.
    it.each([
      ['the folder', () => Promise.resolve()],
      // That call may have stopped before it came to this.
      ['a folder that an earlier call left', () => mkdir(hers, { mode: 0o700 })],
    ])('makes sure that a power cut cannot take %s away again', async (_what, before) => {
      await before();
      const recordFolder = vi.spyOn(people, 'recordFolder').mockImplementation(() => {
        expect(flushed).toEqual([everybody]);
        return Promise.resolve();
      });
      await folders.create(alice);
      expect(recordFolder).toHaveBeenCalledOnce();
    });

    it('does the same for the folder that holds all the others', async () => {
      await rm(everybody, { recursive: true });
      await folders.setUp();
      expect(flushed).toEqual([dataRoot]);
    });

    it('stops when the disk fails', async () => {
      vi.mocked(open).mockRejectedValueOnce(systemError('EIO', everybody));
      await refused(folders.create(alice), 'disk');
      await expectNoRecord();
    });

    it('goes on where a folder cannot be written to the disk by itself, as on some network drives', async () => {
      vi.mocked(open).mockImplementation(async (path, ...rest) => {
        const handle = await realOpen(path, ...rest);
        handle.sync = () => Promise.reject(systemError('EINVAL', everybody));
        return handle;
      });
      await folders.create(alice);
      await expect(folders.open(alice)).resolves.toBe(hers);
    });
  });
});

describe('[isolation-rule-1] who gets a folder', () => {
  // Without a DATA_ROOT, a look at the disk would be refused as 'no-data'.
  const noDisk = (): DiskPersonFolders => openedAs({ dataRoot: join(disk.outside, 'wrong') });

  it.each(NOT_AN_ID)('refuses %s before it asks the database or the disk', async (_what, value) => {
    const folderStatus = vi.spyOn(people, 'folderStatus');
    await refused(noDisk().create(asPersonId(value)), 'unknown-person');
    await refused(noDisk().open(asPersonId(value)), 'unknown-person');
    expect(folderStatus).not.toHaveBeenCalled();
  });

  it('refuses a person the database does not know before it looks at the disk', async () => {
    await refused(noDisk().create(carol), 'unknown-person');
    await refused(noDisk().open(carol), 'unknown-person');
    await people.recordFolder(alice);
    await refused(noDisk().open(alice), 'no-data');
  });

  it('refuses when the database cannot answer', async () => {
    await folders.create(alice);
    const broken = new Error('The database does not answer');
    vi.spyOn(people, 'folderStatus').mockRejectedValue(broken);
    vi.spyOn(people, 'hasAnyFolder').mockRejectedValue(broken);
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

describe.each([
  ['opening', {}],
  // Without the question to the database, all of this is still looked at.
  ['opening again', { again: true }],
])('[isolation-rule-1] %s a person folder', (_what, how) => {
  beforeEach(async () => {
    await folders.create(alice);
    await folders.create(bob);
    await folders.open(alice);
  });

  it("refuses a link, also one to another person's folder", async () => {
    await rm(hers, { recursive: true });
    await symlink(join(everybody, bob), hers);
    const error = await refused(folders.open(alice, how), 'unsafe');
    expect(error.message).toContain('is a link or a file');
    await expect(folders.open(bob)).resolves.toBe(join(everybody, bob));
  });

  it('refuses a link that leads nowhere, and does not make what it leads to', async () => {
    await rm(hers, { recursive: true });
    await symlink(join(disk.outside, 'nowhere'), hers);
    await refused(folders.open(alice, how), 'unsafe');
    expect(await readdir(disk.outside)).toEqual(['data']);
  });

  it('refuses a link in place of the folder that holds all the others', async () => {
    const moved = join(disk.outside, 'moved');
    await mkdir(moved, { mode: 0o700 });
    await mkdir(join(moved, alice), { mode: 0o700 });
    await rm(everybody, { recursive: true });
    await symlink(moved, everybody);
    await refused(folders.open(alice, how), 'unsafe');
    people.add(carol);
    await refused(folders.create(carol), 'unsafe');
    await refused(folders.setUp(), 'unsafe');
    expect(await readdir(moved)).toEqual([alice]);
  });

  it('refuses a file', async () => {
    await rm(hers, { recursive: true });
    await writeFile(hers, '');
    await refused(folders.open(alice, how), 'unsafe');
  });

  describe.each([
    ["the person's folder", () => hers, 'this-person'],
    ['the folder that holds all the others', () => everybody, 'everybody'],
    ['DATA_ROOT', () => dataRoot, 'everybody'],
  ])('when it is about %s', (_what, path, affects) => {
    it.each([
      ['its group', 0o720],
      ['everybody', 0o702],
    ])('refuses one that %s can change', async (_who, loose) => {
      await chmod(path(), loose);
      const error = await refused(folders.open(alice, how), 'unsafe');
      expect(error.affects).toBe(affects);
      expect(await mode(path())).toBe(loose);
    });

    it('refuses one that belongs to another user', async () => {
      pretend({ [path()]: { uid: somebodyElse } });
      await refused(folders.open(alice, how), 'unsafe');
    });

    it('does not take a failure to look for a missing folder', async () => {
      vi.mocked(lstat).mockImplementation((asked) =>
        asked === path() ? Promise.reject(systemError('EIO', path())) : realLstat(asked),
      );
      const error = await refused(folders.open(alice, how), 'disk');
      expect(error.message).toContain('EIO');
      expect(error.affects).toBe(affects);
    });
  });

  it('asks for the folder to be restored when it is gone', async () => {
    await rm(hers, { recursive: true });
    const error = await refused(folders.open(alice, how), 'missing');
    expect(error.message).toContain('restore the folder from a backup');
    expect(error.message).toContain('Do not make an empty one');
  });

  it('refuses a DATA_ROOT that cannot be found because its links go in a circle', async () => {
    const circle = join(disk.outside, 'circle');
    await symlink(circle, circle);
    const error = await refused(openedAs({ dataRoot: circle }).open(alice, how), 'disk');
    expect(error.message).toContain('ELOOP');
    expect(error.affects).toBe('everybody');
  });

  it('accepts a DATA_ROOT that belongs to root and that others can read, and leaves it so', async () => {
    const before = await mode(dataRoot);
    expect(before & 0o055).toBe(0o055);
    const mine = { uid: somebodyElse };
    pretend({ [dataRoot]: { uid: 0 }, [everybody]: mine, [hers]: mine });
    const notRoot = openedAs({ userId: somebodyElse });
    await expect(notRoot.open(alice, how)).resolves.toBe(hers);
    expect(await mode(dataRoot)).toBe(before);
  });

  it('accepts nothing below DATA_ROOT that belongs to root', async () => {
    pretend({ [dataRoot]: { uid: 0 }, [everybody]: { uid: 0 }, [hers]: { uid: 0 } });
    const notRoot = openedAs({ userId: somebodyElse });
    await refused(notRoot.open(alice, how), 'unsafe');
  });

  it('takes away what others can read, for example after a restore', async () => {
    await chmod(everybody, 0o755);
    await chmod(hers, 0o755);
    await expect(folders.open(alice, how)).resolves.toBe(hers);
    expect(await mode(everybody)).toBe(0o700);
    expect(await mode(hers)).toBe(0o700);
  });

  it('refuses one that others can still read afterwards', async () => {
    await chmod(hers, 0o755);
    vi.mocked(chmod).mockResolvedValue(undefined);
    await refused(folders.open(alice, how), 'unsafe');
  });

  it('refuses one that cannot be made private', async () => {
    await chmod(hers, 0o755);
    vi.mocked(chmod).mockRejectedValueOnce(systemError('EPERM', hers));
    const error = await refused(folders.open(alice, how), 'disk');
    expect(error.message).toContain('EPERM');
  });

  it('refuses one on a disk that has become read-only', async () => {
    vi.mocked(access).mockImplementation((path, wanted = constants.F_OK) =>
      (wanted & constants.W_OK) === 0
        ? realAccess(path, wanted)
        : Promise.reject(systemError('EROFS', hers)),
    );
    const error = await refused(folders.open(alice, how), 'disk');
    expect(error.message).toContain('EROFS');
  });

  it('refuses everything on a system without file owners', async () => {
    const onWindows = openedAs({ userId: undefined });
    const error = await refused(onWindows.setUp(), 'unsafe');
    expect(error.message).toContain('Windows');
    people.add(carol);
    await refused(onWindows.create(carol), 'unsafe');
    await refused(onWindows.open(alice, how), 'unsafe');
  });
});

describe('[start-check] looking at the folder of all people', () => {
  it('refuses a disk that is read-only, without a path', async () => {
    vi.mocked(access).mockImplementation((path, wanted = constants.F_OK) =>
      path === everybody && (wanted & constants.W_OK) !== 0
        ? Promise.reject(systemError('EROFS', everybody))
        : realAccess(path, wanted),
    );
    const error = await refused(folders.check(), 'disk');
    expect(error.message).toContain('EROFS');
  });

  it('refuses a folder that others can change, and notices when that is over', async () => {
    await chmod(everybody, 0o770);
    await refused(folders.check(), 'unsafe');
    await chmod(everybody, 0o700);
    await expect(folders.check()).resolves.toBeUndefined();
  });

  it('asks the database nothing', async () => {
    const asked = [vi.spyOn(people, 'folderStatus'), vi.spyOn(people, 'hasAnyFolder')];
    await folders.check();
    for (const one of asked) expect(one).not.toHaveBeenCalled();
  });
});
