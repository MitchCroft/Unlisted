import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProblemError } from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkDataIsKept, readMounts } from './check-data-is-kept.js';

/** A real folder, and a made-up list of what is mounted there. */
let folder: string;

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'unlisted-data-')));
  await mkdir(join(folder, 'data/people'), { recursive: true });
  await mkdir(join(folder, 'other'));
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const line = (path: string, type = 'ext4', root = '/volumes/one') =>
  `613 595 254:1 ${root} ${path} rw,relatime master:1 - ${type} /dev/vda1 rw`;
const ROOT = line('/', 'overlay');

interface Setting {
  readonly dataRoot?: string;
  readonly databaseUrl?: string;
}

/** The message of the refusal, or nothing if the start may go on. */
async function refusal(mounts: readonly string[], setting: Setting = {}): Promise<unknown> {
  const { dataRoot = join(folder, 'data') } = setting;
  const { databaseUrl = `sqlite:${join(dataRoot, 'unlisted.db')}` } = setting;
  try {
    await checkDataIsKept({ isContainer: true, dataRoot, databaseUrl }, () =>
      Promise.resolve([ROOT, ...mounts, ''].join('\n')),
    );
    return undefined;
  } catch (error) {
    if (!(error instanceof ProblemError)) throw error;
    expect(error.problemCode).toBe('START-30');
    // A path can hold the name of a person.
    expect(error.message).not.toContain(folder);
    return error.message;
  }
}

describe('[deployment] the container starts only if its data outlives it', () => {
  it('starts when the data folder is mounted', async () => {
    expect(await refusal([line(join(folder, 'data'))])).toBeUndefined();
  });

  it('starts when the data folder is inside of a mounted one', async () => {
    const dataRoot = join(folder, 'data/people');
    expect(await refusal([line(join(folder, 'data'))], { dataRoot })).toBeUndefined();
  });

  it('does not start when nothing is mounted, and says why', async () => {
    expect(await refusal([])).toMatch(/^The folder in DATA_ROOT is part of the container/);
  });

  it('is not misled by a mounted folder below, beside or with a similar name', async () => {
    await mkdir(join(folder, 'data-2'));
    const mounts = ['data/people', 'data-2', 'other', 'dat'].map((name) =>
      line(join(folder, name)),
    );
    expect(await refusal(mounts)).toMatch(/^The folder in DATA_ROOT/);
  });

  it.each(['tmpfs', 'ramfs'])(
    'does not start when the data would be in memory: %s',
    async (type) => {
      expect(await refusal([line(join(folder, 'data'), type)])).toMatch(
        /^The folder in DATA_ROOT is only in the memory of the computer/,
      );
    },
  );

  // Docker and Podman give a volume without a name 64 letters and digits as one.
  const NO_NAME = '0123456789abcdef'.repeat(4);

  it.each([
    `/var/lib/docker/volumes/${NO_NAME}/_data`,
    `/docker/volumes/${NO_NAME}/_data/below`,
    `/home/somebody/.local/share/containers/storage/volumes/${NO_NAME}/_data`,
  ])('does not start on a volume that nobody has given a name: %s', async (root) => {
    const mounts = [line(join(folder, 'data'), 'ext4', root)];
    expect(await refusal(mounts)).toMatch(
      /^The folder in DATA_ROOT is on a volume without a name.* Give the volume a name/,
    );
  });

  it.each([
    '/var/lib/docker/volumes/unlisted_data/_data',
    // A folder of the computer, and names that only look a little like it.
    `/srv/${NO_NAME}`,
    `/srv/volumes/${NO_NAME}`,
    `/var/lib/docker/volumes/${NO_NAME}0/_data`,
    `/var/lib/docker/volumes/${NO_NAME.slice(1)}/_data`,
    `/var/lib/docker/volumes/a${NO_NAME}/_data`,
  ])('starts on a volume with a name, and on a folder: %s', async (root) => {
    expect(await refusal([line(join(folder, 'data'), 'ext4', root)])).toBeUndefined();
  });

  it('goes by the last of two that are mounted at the same place', async () => {
    const data = join(folder, 'data');
    expect(await refusal([line(data, 'tmpfs'), line(data)])).toBeUndefined();
    expect(await refusal([line(data), line(data, 'tmpfs')])).toMatch(/memory/);
  });

  it('follows a link to where the data really is', async () => {
    await symlink(join(folder, 'other'), join(folder, 'link'));
    const setting = { dataRoot: join(folder, 'link') };
    expect(await refusal([line(join(folder, 'other'))], setting)).toBeUndefined();
    expect(await refusal([line(join(folder, 'link'))], setting)).toMatch(
      /^The folder in DATA_ROOT/,
    );
  });

  it('reads a path with a space or a backslash, which the system writes as numbers', async () => {
    const dataRoot = join(folder, 'my \\data');
    await mkdir(dataRoot);
    const written = dataRoot.replace(' ', '\\040').replace('\\data', '\\134data');
    expect(await refusal([line(written)], { dataRoot })).toBeUndefined();
  });

  it('looks at the folder above when the folder itself is not there yet', async () => {
    const dataRoot = join(folder, 'data/new/unlisted');
    expect(await refusal([line(join(folder, 'data'))], { dataRoot })).toBeUndefined();
    expect(await refusal([], { dataRoot })).toMatch(/^The folder in DATA_ROOT/);
  });

  it('asks the same of the file of a SQLite database', async () => {
    const mounts = [line(join(folder, 'data'))];
    const databaseUrl = `sqlite:${join(folder, 'other/unlisted.db')}`;
    expect(await refusal(mounts, { databaseUrl })).toMatch(
      /^The SQLite file in DATABASE_URL is part of the container/,
    );
    await symlink(join(folder, 'data/real.db'), join(folder, 'other/unlisted.db'));
    await writeFile(join(folder, 'data/real.db'), '');
    expect(await refusal(mounts, { databaseUrl })).toBeUndefined();
  });

  it('does not ask that of a database on a server', async () => {
    const databaseUrl = 'postgres://unlisted:made-up@db.example.org/unlisted';
    expect(await refusal([line(join(folder, 'data'))], { databaseUrl })).toBeUndefined();
    expect(await refusal([], { databaseUrl })).toMatch(/^The folder in DATA_ROOT/);
  });

  it.each([
    ['cannot be read', () => Promise.reject(new Error('made-up-marker'))],
    ['is empty', () => Promise.resolve('')],
    ['is something else', () => Promise.resolve('made-up-marker\n')],
  ])('does not start when the list of mounted folders %s', async (_what, readList) => {
    const databaseUrl = 'sqlite:./unlisted.db';
    const checked = checkDataIsKept({ isContainer: true, dataRoot: folder, databaseUrl }, readList);
    await expect(checked).rejects.toMatchObject({
      problemCode: 'START-30',
      message: expect.not.stringContaining('made-up-marker') as string,
    });
  });

  it('asks nothing outside of the container', async () => {
    const setting = { isContainer: false, dataRoot: folder, databaseUrl: 'sqlite:./unlisted.db' };
    await checkDataIsKept(setting, () => Promise.reject(new Error('not to be asked')));
  });

  it.runIf(process.platform === 'linux')('understands the list of this system', async () => {
    const setting = { isContainer: true, dataRoot: '/proc/self', databaseUrl: 'postgres://db/x' };
    await checkDataIsKept(setting, readMounts);
  });
});
