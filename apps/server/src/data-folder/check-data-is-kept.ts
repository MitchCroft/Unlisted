import { readFile, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { ProblemError } from '@unlisted/core';
import { parseDatabaseUrl } from '@unlisted/db';
import type { AppConfig } from '../config.js';

/** What the kernel says is mounted where, for this process. */
export const readMounts = (): Promise<string> => readFile('/proc/self/mountinfo', 'utf8');

/**
 * Refuses to start in a container when the data would be gone together with the container, when the
 * computer is switched off, or when nobody would find it again. Otherwise the app would work, look newly installed after the next update, and
 * write to every company a second time.
 *
 * It sees only what is mounted into the container. When a disk of the computer itself is missing, its empty
 * folder can still be mounted, and that looks the same from here (#241).
 */
export async function checkDataIsKept(
  config: Pick<AppConfig, 'isContainer' | 'dataRoot' | 'databaseUrl'>,
  readList: () => Promise<string>,
): Promise<void> {
  if (!config.isContainer) return;
  const mounts = parseMounts(await readList().catch(() => ''));
  if (mounts.length === 0) {
    throw new ProblemError(
      'START-30',
      'The system does not say which folders are mounted, so nobody knows whether the data would be kept',
    );
  }
  await checkPlace('The folder in DATA_ROOT', config.dataRoot, mounts);
  const database = parseDatabaseUrl(config.databaseUrl);
  if (database.dialect === 'sqlite') {
    await checkPlace('The SQLite file in DATABASE_URL', database.path, mounts);
  }
}

interface Mount {
  /** The folder on its disk that is mounted. */
  readonly source: string;
  readonly path: string;
  readonly type: string;
}

/** Each line is "<id> <parent> <device> <root> <path> <options> [...] - <type> <source> <options>". */
function parseMounts(list: string): readonly Mount[] {
  return list.split('\n').flatMap((line) => {
    const [before = '', after = ''] = line.split(' - ');
    const [, , , source = '', path] = before.split(' ');
    const type = after.split(' ')[0];
    if (path === undefined || type === undefined || !path.startsWith('/')) return [];
    // A space, a tab, a line break and a backslash are written as numbers.
    const plain = path.replace(/\\([0-7]{3})/g, (_all, number: string) =>
      String.fromCharCode(parseInt(number, 8)),
    );
    return [{ source, path: plain, type }];
  });
}

/**
 * A volume that Docker or Podman had to name by itself, because the operator gave no name. The next
 * container gets a new, empty one. With a program that keeps its volumes in another way, this finds nothing.
 */
const WITHOUT_A_NAME = /\/volumes\/[0-9a-f]{64}\/_data(\/|$)/;

async function checkPlace(what: string, place: string, mounts: readonly Mount[]): Promise<void> {
  const path = await whereItReallyIs(resolve(place));
  // The deepest one counts, and of two at the same place the one that was mounted last.
  const mount = mounts
    .filter((one) => isInside(path, one.path))
    .reduce<Mount | undefined>(
      (best, one) => (best === undefined || one.path.length >= best.path.length ? one : best),
      undefined,
    );
  if (mount === undefined || mount.path === '/') {
    throw new ProblemError(
      'START-30',
      `${what} is part of the container, so everything in it would be lost with the next update. Mount ` +
        'a volume or a folder of this computer there, as the compose file of Unlisted does',
    );
  }
  if (mount.type === 'tmpfs' || mount.type === 'ramfs') {
    throw new ProblemError(
      'START-30',
      `${what} is only in the memory of the computer, so everything in it would be lost with the next ` +
        'stop. Mount a volume or a folder on a disk there, as the compose file of Unlisted does',
    );
  }
  if (WITHOUT_A_NAME.test(mount.source)) {
    throw new ProblemError(
      'START-30',
      `${what} is on a volume without a name, so the next container would begin with a new, empty one. ` +
        'Give the volume a name, as the compose file of Unlisted does',
    );
  }
}

const isInside = (path: string, folder: string): boolean =>
  folder === '/' || path === folder || path.startsWith(`${folder}/`);

/** With links followed. What is not there yet will be made in the folder above that is. */
async function whereItReallyIs(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    const above = dirname(path);
    return above === path ? path : whereItReallyIs(above);
  }
}
