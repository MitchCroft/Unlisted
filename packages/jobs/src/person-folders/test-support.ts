import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FakeKnownPeople } from '@unlisted/testing';
import { DiskPersonFolders } from './disk-person-folders.js';
import type { PersonFoldersHarness } from './person-folders-contract.js';

export interface DiskHarness extends PersonFoldersHarness {
  readonly folders: DiskPersonFolders;
  /** Holds `DATA_ROOT` and nothing else, for what a test wants to put beside it. */
  readonly outside: string;
  readonly dataRoot: string;
}

/** Folders in a new `DATA_ROOT` on the real disk, as an operator makes one. */
export async function createDiskHarness(people: FakeKnownPeople): Promise<DiskHarness> {
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'unlisted-people-')));
  const dataRoot = join(outside, 'data');
  const [disk, mountPoint] = [join(outside, 'disk'), join(outside, 'mount-point')];
  await mkdir(dataRoot, { mode: 0o755 });
  return {
    folders: new DiskPersonFolders({ dataRoot, people, userId: process.geteuid?.() }),
    outside,
    dataRoot,
    // The folder that a disk is mounted on is there all the time. It shows when the disk is gone.
    unmount: async () => {
      await mkdir(mountPoint, { recursive: true, mode: 0o755 });
      await rename(dataRoot, disk);
      await rename(mountPoint, dataRoot);
    },
    mount: async () => {
      await rename(dataRoot, mountPoint);
      await rename(disk, dataRoot);
    },
    lose: (personId) => rm(join(dataRoot, 'people', personId), { recursive: true }),
    close: () => rm(outside, { recursive: true }),
  };
}
