import type * as ChildProcess from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PersonId } from '@unlisted/core';
import { FakeUpstreamGateway } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackageFolderVersionReader } from './installed-version.js';
import { UPSTREAM_LOCK } from './upstream-lock.js';
import { VersionCheckedGateway } from './version-checked-gateway.js';

// The reader starts no process: here it cannot even load the module that would.
vi.mock('node:child_process', () => {
  throw new Error('Reading the installed version must not start a process');
});

// The pinned version, so that a check that lets something through also lets a job start.
const VERSION = UPSTREAM_LOCK.version;
const OTHER_VERSION = VERSION.replace(/\d$/, (digit) => String((Number(digit) + 1) % 10));
const METADATA = metadata();

/** Synthetic metadata: `headers` go below the version. */
function metadata({ name = 'fuck-data-brokers', version = VERSION, headers = '' } = {}): string {
  return `Metadata-Version: 2.4\nName: ${name}\nVersion: ${version}\n${headers}\n# Read me – ü\n`;
}

let root: string;
/** As `pip install --target` leaves it. */
let packages: string;
let distInfo: string;
let file: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'unlisted-version-'));
  packages = join(root, 'packages');
  distInfo = join(packages, `fuck_data_brokers-${VERSION}.dist-info`);
  file = join(distInfo, 'METADATA');
  mkdirSync(join(packages, 'bin'), { recursive: true });
  mkdirSync(join(packages, 'fuck_data_brokers'));
  install();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function install(folder = distInfo, content: string | Buffer = METADATA): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'METADATA'), content);
}

function read(folder = packages): Promise<string | undefined> {
  return new PackageFolderVersionReader(folder).read();
}

/** The version is unknown, and a job is refused because of that. */
async function expectRefused(problem: RegExp): Promise<void> {
  await expect(read()).rejects.toThrow(problem);
  const upstream = new FakeUpstreamGateway();
  const gateway = new VersionCheckedGateway(upstream, new PackageFolderVersionReader(packages));
  await expect(gateway.prepare('p1' as PersonId)).rejects.toThrow(problem);
  expect(upstream.calls).toEqual([]);
}

describe('[upstream-version] PackageFolderVersionReader', () => {
  it('gives the full version string from the files of the package, without a process', async () => {
    expect(await read()).toBe(VERSION);
  });

  it('gives a version that is not supported too, so that the refusal can name it', async () => {
    renameSync(distInfo, join(packages, 'fuck_data_brokers-1.0.0.dist-info'));
    install(join(packages, 'fuck_data_brokers-1.0.0.dist-info'), metadata({ version: '1.0.0' }));
    expect(await read()).toBe('1.0.0');
  });

  it('reads again every time, because the package can be replaced while the app runs', async () => {
    const reader = new PackageFolderVersionReader(packages);
    expect(await reader.read()).toBe(VERSION);
    rmSync(distInfo, { recursive: true });
    install(
      join(packages, `fuck_data_brokers-${OTHER_VERSION}.dist-info`),
      metadata({ version: OTHER_VERSION }),
    );
    expect(await reader.read()).toBe(OTHER_VERSION);
  });

  it('looks past other packages, as in the site-packages folder of a virtual environment', async () => {
    for (const name of ['pip-26.3', 'fuck_data_brokers_extra-1.0', 'not_fuck_data_brokers-1.0']) {
      install(join(packages, `${name}.dist-info`), 'Name: other\nVersion: 1.0\n');
    }
    expect(await read()).toBe(VERSION);
  });

  it('reads a package folder that is reached through a link', async () => {
    symlinkSync(packages, join(root, 'current'));
    expect(await read(join(root, 'current'))).toBe(VERSION);
  });

  it('gives nothing when upstream is not installed', async () => {
    rmSync(distInfo, { recursive: true });
    install(join(packages, 'pip-26.3.dist-info'), 'Name: pip\nVersion: 26.3\n');
    expect(await read()).toBeUndefined();
  });

  it('refuses a path that is not absolute, which a job would look for in another folder', () => {
    for (const path of [relative(process.cwd(), packages), '.', '']) {
      expect(() => new PackageFolderVersionReader(path)).toThrow(/absolute path/);
    }
  });

  it('fails, rather than reporting nothing installed, when the package folder is not there', async () => {
    renameSync(packages, join(root, 'elsewhere'));
    await expectRefused(/^Could not read the installed upstream version in .*ENOENT/);
    writeFileSync(packages, METADATA);
    await expectRefused(/^Could not read the installed upstream version in .*ENOTDIR/);
  });

  it.each([
    ['another version', `fuck_data_brokers-${OTHER_VERSION}.dist-info`],
    ['the same version in another spelling', `Fuck.Data--Brokers-${VERSION}.dist-info`],
    ['a name in capitals', 'FUCK_DATA_BROKERS-1.0.0.DIST-INFO'],
    // The Kelvin sign, which Python turns into a k.
    ['a name that only looks different to Python', 'fuc\u212A_data_brokers-1.0.0.dist-info'],
    ['a name with a line break', `fuck_data_brokers-1\n0.dist-info`],
    ['a name without a version', 'fuck_data_brokers.dist-info'],
    ['an older kind of installation', `fuck_data_brokers-${VERSION}.egg-info`],
  ])('refuses a second set of version files: %s', async (_what, name) => {
    mkdirSync(join(packages, name));
    await expectRefused(/more than one/);
  });

  it.each([
    ['another version', `fuck_data_brokers-${OTHER_VERSION}.dist-info`, /two different versions/],
    ['more text', `fuck_data_brokers-${VERSION}x.dist-info`, /two different versions/],
    ['another spelling', `fuck-data-brokers-${VERSION}.dist-info`, /unexpected name/],
    ['no version', 'fuck_data_brokers-.dist-info', /unexpected name/],
    ['a line break', `fuck_data_brokers-${VERSION}\n.dist-info`, /unexpected name/],
    [
      'the ending of an older kind of installation',
      `fuck_data_brokers-${VERSION}.egg-info`,
      /unexpected name/,
    ],
  ])('refuses a folder of version files whose name has %s', async (_what, name, problem) => {
    renameSync(distInfo, join(packages, name));
    await expectRefused(problem);
  });

  it.each<[string, string | Buffer, RegExp]>([
    ['nothing in it', '', /plain list of headers/],
    ['the name of another package', metadata({ name: 'other' }), /not fuck-data-brokers/],
    ['no name', `Metadata-Version: 2.4\nVersion: ${VERSION}\n`, /its name exactly once/],
    ['two names', metadata({ headers: 'Name: other\n' }), /its name exactly once/],
    ['no version', 'Name: fuck-data-brokers\n', /its version exactly once/],
    [
      'a version in the text only',
      `Name: fuck-data-brokers\n\nVersion: ${VERSION}\n`,
      /its version exactly once/,
    ],
    ['two versions', metadata({ headers: `Version: ${OTHER_VERSION}\n` }), /its version exactly/],
    ['its version twice', metadata({ headers: `Version: ${VERSION}\n` }), /its version exactly/],
    [
      'a second version in lower case',
      metadata({ headers: `version: ${OTHER_VERSION}\n` }),
      /its version exactly once/,
    ],
    ['another version', metadata({ version: OTHER_VERSION }), /two different versions/],
    ['text after the version', metadata({ version: `${VERSION} x` }), /two different versions/],
    ['a version over two lines', metadata({ version: `${VERSION}\n x` }), /two different versions/],
    ['an empty version', metadata({ version: '' }), /two different versions/],
    [
      'a version behind a carriage return',
      `Name: fuck-data-brokers\rVersion: ${OTHER_VERSION}\nVersion: ${VERSION}\n`,
      /plain list of headers/,
    ],
    ['a line that is not a header', metadata({ headers: 'example\n' }), /plain list of headers/],
    ['a byte order mark', `\ufeff${METADATA}`, /plain list of headers/],
    ['UTF-16 text', Buffer.from(METADATA, 'utf16le'), /plain list of headers/],
    ['Latin-1 text', Buffer.from(METADATA, 'latin1'), /plain list of headers/],
    ['a zero byte', metadata({ version: `${VERSION}\0` }), /plain list of headers/],
  ])('refuses a METADATA file with %s', async (_what, content, problem) => {
    writeFileSync(file, content);
    await expectRefused(problem);
  });

  describe('when a file is not what it should be', () => {
    let elsewhere: string;

    beforeEach(() => {
      elsewhere = join(root, 'elsewhere');
      install(elsewhere);
    });

    it('refuses a missing METADATA file', async () => {
      rmSync(file);
      await expectRefused(/ENOENT/);
    });

    it('refuses a METADATA file that is a link, even to a good one', async () => {
      rmSync(file);
      symlinkSync(join(elsewhere, 'METADATA'), file);
      await expectRefused(/ELOOP/);
    });

    it('refuses a METADATA file that is a folder', async () => {
      rmSync(file);
      mkdirSync(file);
      await expectRefused(/not an ordinary file/);
    });

    it('refuses a METADATA file that is a named pipe, without waiting for a writer', async () => {
      rmSync(file);
      const { execFileSync } = await vi.importActual<typeof ChildProcess>('node:child_process');
      execFileSync('mkfifo', [file]);
      await expectRefused(/not an ordinary file/);
    });

    it('refuses a folder of version files that is a link, even to a good one', async () => {
      rmSync(distInfo, { recursive: true });
      symlinkSync(elsewhere, distInfo);
      await expectRefused(/not an ordinary folder/);
    });

    it('refuses a file in place of the folder', async () => {
      rmSync(distInfo, { recursive: true });
      writeFileSync(distInfo, METADATA);
      await expectRefused(/not an ordinary folder/);
    });

    it.skipIf(process.getuid?.() === 0)('refuses a METADATA file it may not read', async () => {
      chmodSync(file, 0o000);
      await expectRefused(/EACCES/);
    });

    it('refuses a METADATA file over 1 MiB, however large, without reading all of it', async () => {
      truncateSync(file, 1024 * 1024 + 1);
      await expectRefused(/too large/);
      // A sparse file: it takes no room, but nobody could hold it in memory.
      truncateSync(file, 1024 ** 4);
      await expectRefused(/too large/);
    });

    it('reads a METADATA file of exactly 1 MiB', async () => {
      writeFileSync(file, METADATA.padEnd(1024 * 1024 - 3, 'x'));
      expect(await read()).toBe(VERSION);
    });
  });

  it.each<[string, () => void]>([
    [
      'grows',
      () => {
        appendFileSync(file, 'x');
      },
    ],
    [
      'shrinks',
      () => {
        truncateSync(file, 10);
      },
    ],
    [
      'is written again at the same length',
      () => {
        writeFileSync(file, METADATA);
      },
    ],
    [
      'is deleted',
      () => {
        rmSync(distInfo, { recursive: true });
      },
    ],
  ])('refuses a METADATA file that %s while it is read', async (_what, change) => {
    // Some systems note the time of a change in steps of a few milliseconds.
    await sleep(20);
    const handle = await open(file);
    const files = Object.getPrototypeOf(handle) as FileHandle;
    await handle.close();
    const readChunk = Reflect.get(files, 'read') as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(files, 'read').mockImplementationOnce(async function (this: FileHandle, ...args) {
      const chunk = await readChunk.apply(this, args);
      change();
      return chunk as never;
    });
    await expect(read()).rejects.toThrow(/changed while it was read/);
  });
});
