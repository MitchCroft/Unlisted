import type * as ChildProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describeError, type PersonId } from '@unlisted/core';
import { FakeUpstreamGateway, NEVER_STOPS } from '@unlisted/testing';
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
let code: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'unlisted-version-'));
  packages = join(root, 'packages');
  distInfo = join(packages, `fuck_data_brokers-${VERSION}.dist-info`);
  file = join(distInfo, 'METADATA');
  code = join(packages, 'fuck_data_brokers');
  mkdirSync(join(packages, 'bin'), { recursive: true });
  writeFileSync(join(packages, 'bin', 'fuck-data-brokers'), '#!/usr/bin/python3\n');
  writeMetadata();
  writeCode();
  writeList();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function writeMetadata(folder = distInfo, content: string | Buffer = METADATA): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'METADATA'), content);
}

/** Upstream's code holds its version too. */
function writeCode(version = VERSION): void {
  mkdirSync(code, { recursive: true });
  writeFileSync(join(code, '__init__.py'), `"""Synthetic – ü."""\n\nVERSION = '${version}'\n\n`);
  writeFileSync(join(code, 'replies.py'), 'def read():\n    return 0\n');
  mkdirSync(join(code, 'data'), { recursive: true });
  writeFileSync(join(code, 'data', 'brokers.json'), '[]\n');
  writeFileSync(join(code, 'py.typed'), '');
}

/** The lines of pip's list, `RECORD`, for what is in the two folders now. */
function listLines(folder = distInfo): string[] {
  const rows = [code, folder].flatMap((one) =>
    readdirSync(one, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)),
  );
  return rows
    .filter((path) => path !== join(folder, 'RECORD'))
    .map((path) => {
      const content = readFileSync(path);
      const hash = createHash('sha256').update(content).digest('base64url');
      return `${relative(packages, path)},sha256=${hash},${String(content.length)}`;
    })
    .concat(`${relative(packages, join(folder, 'RECORD'))},,`);
}

/** pip's own line for the start script, which names a place beside the folder. */
const START_SCRIPT = `../../bin/fuck-data-brokers,sha256=${'A'.repeat(43)},229`;

/** Writes the list as pip does. */
function writeList(lines = [START_SCRIPT, ...listLines()], folder = distInfo): void {
  writeFileSync(join(folder, 'RECORD'), lines.map((line) => `${line}\r\n`).join(''));
}

/** Replaces the installed release by another. */
function replaceWith(version: string): void {
  rmSync(distInfo, { recursive: true });
  const folder = join(packages, `fuck_data_brokers-${version}.dist-info`);
  writeMetadata(folder, metadata({ version }));
  writeCode(version);
  writeList(listLines(folder), folder);
}

function read(folder = packages): Promise<string | undefined> {
  return new PackageFolderVersionReader(folder).read();
}

/** Starts a job behind the check that the app makes before each one. */
async function startJob(upstream = new FakeUpstreamGateway()): Promise<void> {
  const reader = new PackageFolderVersionReader(packages);
  const profile = { name: 'Zoë', email: 'zoe@example.org', place: 'australia' };
  const gateway = new VersionCheckedGateway(upstream, reader);
  await gateway.setProfile('p1' as PersonId, profile, NEVER_STOPS);
}

async function expectJobRefused(reason: RegExp): Promise<void> {
  const upstream = new FakeUpstreamGateway();
  await expect(startJob(upstream)).rejects.toThrow(reason);
  expect(upstream.calls).toEqual([]);
}

/** The version is unknown, and a job is refused because of that. */
async function expectRefused(problem: RegExp): Promise<void> {
  await expect(read()).rejects.toThrow(problem);
  await expectJobRefused(problem);
}

describe('[upstream-version] PackageFolderVersionReader', () => {
  it('gives the full version string from the files of the package, without a process', async () => {
    expect(await read()).toBe(VERSION);
    await startJob();
  });

  it('gives a version that is not supported too, so that the refusal can name it', async () => {
    replaceWith('1.0.0');
    expect(await read()).toBe('1.0.0');
    await expectJobRefused(/upstream 1\.0\.0 is installed, which .* does not support/);
  });

  it('reads again every time, because the package can be replaced while the app runs', async () => {
    const reader = new PackageFolderVersionReader(packages);
    expect(await reader.read()).toBe(VERSION);
    replaceWith(OTHER_VERSION);
    expect(await reader.read()).toBe(OTHER_VERSION);
  });

  it('looks past other packages, as in the site-packages folder of a virtual environment', async () => {
    for (const name of ['pip-26.3', 'fuck_data_brokers_extra-1.0', 'not_fuck_data_brokers-1.0']) {
      writeMetadata(join(packages, `${name}.dist-info`), 'Name: other\nVersion: 1.0\n');
    }
    expect(await read()).toBe(VERSION);
  });

  it('reads a package folder that is reached through a link', async () => {
    symlinkSync(packages, join(root, 'current'));
    expect(await read(join(root, 'current'))).toBe(VERSION);
  });

  it('gives nothing when upstream is not installed', async () => {
    rmSync(distInfo, { recursive: true });
    writeMetadata(join(packages, 'pip-26.3.dist-info'), 'Name: pip\nVersion: 26.3\n');
    expect(await read()).toBeUndefined();
    await expectJobRefused(/upstream is not installed/);
  });

  it('refuses a path that is not absolute, which a job would look for in another folder', () => {
    for (const path of [relative(process.cwd(), packages), '.', '']) {
      expect(() => new PackageFolderVersionReader(path)).toThrow(/absolute path/);
    }
  });

  it('fails, rather than reporting nothing installed, when the package folder is not there', async () => {
    renameSync(packages, join(root, 'elsewhere'));
    await expectRefused(/: its folder cannot be read \(ENOENT\)\. /);
    writeFileSync(packages, METADATA);
    await expectRefused(/: its folder cannot be read \(ENOTDIR\)\. /);
  });

  it.each([
    ['another version', `fuck_data_brokers-${OTHER_VERSION}.dist-info`],
    ['the same version in another spelling', `Fuck.Data--Brokers-${VERSION}.dist-info`],
    ['a name in capitals', 'FUCK_DATA_BROKERS-1.0.0.DIST-INFO'],
    // The Kelvin sign, which Python turns into a k.
    ['a name that Python reads the same', 'fuc\u212A_data_brokers-1.0.0.dist-info'],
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
    ['a space', `fuck_data_brokers-${VERSION} x.dist-info`, /unexpected name/],
    ['two endings', `fuck_data_brokers-${VERSION}.dist-info.dist-info`, /unexpected name/],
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
      writeMetadata(elsewhere);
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
      await expectRefused(/not in an ordinary folder/);
    });

    it('refuses a file in place of the folder', async () => {
      rmSync(distInfo, { recursive: true });
      writeFileSync(distInfo, METADATA);
      await expectRefused(/not in an ordinary folder/);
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
      writeList();
      expect(await read()).toBe(VERSION);
    });
  });

  describe('when the code is not what the version files say', () => {
    it('refuses code of another version, which pip can leave behind for good', async () => {
      // `pip install --target` into a folder with an older release keeps the old code, although it
      // says that it installed the new one. Here somebody then removed the older version files.
      writeCode(OTHER_VERSION);
      await expectRefused(/code is not of the version/);
    });

    it('refuses code without a version', async () => {
      writeFileSync(join(code, '__init__.py'), `# ${VERSION}\n`);
      await expectRefused(/code is not of the version/);
    });

    it.each([
      ['text before it', `OLD_VERSION = '${VERSION}'`],
      ['text after it', `VERSION = '${VERSION}' + 'x'`],
    ])('refuses code where the version line has %s', async (_what, line) => {
      writeFileSync(join(code, '__init__.py'), `"""Synthetic."""\n\n${line}\n`);
      await expectRefused(/code is not of the version/);
    });

    it('refuses version files without the code', async () => {
      rmSync(code, { recursive: true });
      await expectRefused(/__init__\.py is not in an ordinary folder/);
      mkdirSync(code);
      await expectRefused(/ENOENT/);
    });

    it('refuses code that is a link, even to good code', async () => {
      const elsewhere = join(root, 'elsewhere');
      renameSync(code, elsewhere);
      symlinkSync(elsewhere, code);
      await expectRefused(/__init__\.py is not in an ordinary folder/);
      rmSync(code);
      mkdirSync(code);
      symlinkSync(join(elsewhere, '__init__.py'), join(code, '__init__.py'));
      await expectRefused(/ELOOP/);
    });
  });

  describe('what the operator reads', () => {
    it('says what is wrong and what to do, without the path of the folder', async () => {
      appendFileSync(join(code, 'replies.py'), '# changed\n');
      const error: unknown = await startJob().catch((reason: unknown) => reason);
      expect(describeError(error)).toEqual({
        error: 'UpstreamError',
        failure: 'not-finished',
        reason:
          'Upstream was not started, because something is wrong with its installation: fuck_data_brokers/replies.py is not the file that was installed. Install it again, into an empty folder',
        problemCode: 'JOB-05',
      });
    });

    it.each<[string, () => void]>([
      [
        'its folder is missing',
        () => {
          rmSync(packages, { recursive: true });
        },
      ],
      [
        'a file is missing',
        () => {
          rmSync(file);
        },
      ],
      [
        'a file is a link',
        () => {
          rmSync(file);
          symlinkSync(join(root, 'nowhere'), file);
        },
      ],
      [
        'the list is missing',
        () => {
          rmSync(join(distInfo, 'RECORD'));
        },
      ],
      [
        'the list names a file somewhere else',
        () => {
          writeList([...listLines(), `${root}/other,,`]);
        },
      ],
    ])('never holds that path (%s)', async (_what, change) => {
      change();
      const error: unknown = await read().catch((reason: unknown) => reason);
      expect(describeError(error)).toMatchObject({ failure: 'not-finished' });
      expect(JSON.stringify(describeError(error))).not.toContain(root);
    });

    it('leaves out a name that upstream would not have', async () => {
      writeFileSync(join(code, 'Zoë\n.txt'), '');
      await expectRefused(/: a file in its folder was not installed with it\. /);
    });

    // A damaged list can hold a name of any length, and each refused job writes one entry.
    it('leaves out a name that is longer than any that upstream has', async () => {
      const lines = listLines();
      const listed = (name: string) => {
        writeList([...lines, `fuck_data_brokers/${name},sha256=${'a'.repeat(43)},1`]);
      };
      const longest = 'x'.repeat(200 - 'fuck_data_brokers/'.length);
      listed(longest);
      await expectRefused(new RegExp(`: fuck_data_brokers/${longest} is missing\\. `));
      for (const name of [`${longest}x`, 'x'.repeat(900_000)]) {
        listed(name);
        await expectRefused(/: a file in its folder is missing\. /);
      }

      const path = join(code, `${longest}x`);
      listed(`${longest}x`);
      symlinkSync(join(root, 'nowhere'), path);
      await expectRefused(/: a file in its folder is not an ordinary file\. /);
      rmSync(path);
      writeFileSync(path, 'x');
      await expectRefused(/: a file in its folder is not the file that was installed\. /);
      truncateSync(path, 1024 * 1024 + 1);
      await expectRefused(/: a file in its folder is too large\. /);
      writeList(lines);
      await expectRefused(/: a file in its folder was not installed with it\. /);
    });

    // To install it again in the same way would not help. Root may read everything.
    it.skipIf(process.getuid?.() === 0)(
      'says who has to read the files when the app may not',
      async () => {
        const long = join(code, 'x'.repeat(200));
        writeFileSync(long, '');
        writeList();
        for (const [path, what] of [
          [packages, 'its folder'],
          [join(code, 'data'), 'fuck_data_brokers/data'],
          [join(code, 'replies.py'), 'fuck_data_brokers/replies.py'],
          [long, 'a file in its folder'],
        ] as const) {
          const { mode } = statSync(path);
          chmodSync(path, 0o000);
          const error: unknown = await read().catch((reason: unknown) => reason);
          chmodSync(path, mode);
          expect(describeError(error)).toMatchObject({
            reason:
              'Upstream was not started, because something is wrong with its installation: ' +
              `${what} cannot be read (EACCES). Let the user that the app runs as read the folder of ` +
              'the installation and everything in it',
          });
        }
        expect(await read()).toBe(VERSION);
      },
    );

    // The text of any other error can hold a path.
    it('passes on an error of another kind as it is, and the log gets nothing from its text', async () => {
      const problem = new RangeError(`something about ${root}`);
      const handle = await open(file);
      vi.spyOn(Object.getPrototypeOf(handle) as FileHandle, 'read').mockRejectedValueOnce(problem);
      await handle.close();
      const error: unknown = await read().catch((reason: unknown) => reason);
      expect(error).toBe(problem);
      expect(describeError(error)).toEqual({ error: 'RangeError' });
    });
  });

  describe('when it compares the files with the list of the installation', () => {
    /** Files of each kind that the list has. */
    const LISTED = [
      'fuck_data_brokers/__init__.py',
      'fuck_data_brokers/replies.py',
      'fuck_data_brokers/data/brokers.json',
      `fuck_data_brokers-${VERSION}.dist-info/licenses/LICENSE`,
    ];

    beforeEach(() => {
      mkdirSync(join(distInfo, 'licenses'));
      writeFileSync(join(distInfo, 'licenses', 'LICENSE'), 'Synthetic licence\n');
      writeList();
    });

    it.each<[string, (lines: string[]) => string]>([
      ['pip and --target', (lines) => `${[START_SCRIPT, ...lines].join('\r\n')}\r\n`],
      [
        'pip and a virtual environment',
        (lines) => `${[`../${START_SCRIPT}`, ...lines].join('\r\n')}\r\n`,
      ],
      ['uv', (lines) => `${[START_SCRIPT.replace('../../', ''), ...lines].join('\n')}\n`],
    ])('accepts the list of %s', async (_what, list) => {
      writeFileSync(join(distInfo, 'RECORD'), list(listLines()));
      expect(await read()).toBe(VERSION);
    });

    it.each(['in the list', 'not in the list'])(
      'does not mind compiled files, %s, which pip lists without a hash',
      async (kind) => {
        mkdirSync(join(code, 'data', '__pycache__'), { recursive: true });
        mkdirSync(join(code, '__pycache__'));
        const lines = listLines();
        writeFileSync(join(code, '__pycache__', 'replies.cpython-313.pyc'), 'compiled');
        // What Python leaves behind when it is stopped while it writes one.
        writeFileSync(join(code, '__pycache__', 'replies.cpython-313.pyc.140234'), 'comp');
        const compiled = ['replies.cpython-313.pyc', 'gone.cpython-313.pyc'];
        const more = compiled.map((name) => `fuck_data_brokers/__pycache__/${name},,`);
        writeList(kind === 'in the list' ? [...lines, ...more] : lines);
        expect(await read()).toBe(VERSION);
      },
    );

    it.each(LISTED)('refuses the job when %s is not as it was installed', async (path) => {
      const listed = join(packages, path);
      const content = readFileSync(listed);
      const elsewhere = join(root, 'elsewhere');
      const problem = (what: string) =>
        new RegExp(`installation: ${path.replaceAll('.', '\\.')} ${what}\\. `);

      // The same length and, in `__init__.py`, still the right version.
      const changed = Buffer.from(content);
      changed[1] = 'x'.charCodeAt(0);
      writeFileSync(listed, changed);
      await expectRefused(problem('is not the file that was installed'));
      for (const other of [Buffer.concat([content, content]), Buffer.from(`${String(content)}#`)]) {
        writeFileSync(listed, other);
        await expectRefused(problem('is not the file that was installed'));
      }

      rmSync(listed);
      if (path.endsWith('__init__.py'))
        await expectRefused(/__init__\.py cannot be read \(ENOENT\)/);
      else await expectRefused(problem('is missing'));

      writeFileSync(elsewhere, content);
      symlinkSync(elsewhere, listed);
      if (path.endsWith('__init__.py'))
        await expectRefused(/__init__\.py cannot be read \(ELOOP\)/);
      else await expectRefused(problem('is not an ordinary file'));

      rmSync(listed);
      writeFileSync(listed, content);
      expect(await read()).toBe(VERSION);
    });

    it('refuses the job when a folder with listed files is a link', async () => {
      const elsewhere = join(root, 'elsewhere');
      for (const [folder, path] of [
        [join(code, 'data'), 'fuck_data_brokers/data'],
        [join(distInfo, 'licenses'), 'LICENSE'],
      ] as const) {
        renameSync(folder, elsewhere);
        symlinkSync(elsewhere, folder);
        await expectRefused(new RegExp(path));
        rmSync(folder);
        renameSync(elsewhere, folder);
      }
      expect(await read()).toBe(VERSION);
    });

    // Python takes a folder with that name before the module, and compiled C code before both.
    it.each([
      'removed_since.py',
      'replies/__init__.py',
      'replies.cpython-313-x86_64-linux-gnu.so',
      'data/more.json',
    ])(
      'refuses the job when the code has a file that was not installed with it: %s',
      async (name) => {
        mkdirSync(join(code, name, '..'), { recursive: true });
        writeFileSync(join(code, name), '');
        await expectRefused(
          new RegExp(
            `installation: fuck_data_brokers/${name.replaceAll('.', '\\.')} was not installed with it`,
          ),
        );
      },
    );

    it('does not mind what jobs never load', async () => {
      writeFileSync(join(distInfo, 'notes.txt'), 'x');
      mkdirSync(join(code, 'empty'));
      mkdirSync(join(packages, 'other'));
      writeFileSync(join(packages, 'other', '__init__.py'), 'x');
      rmSync(join(packages, 'bin'), { recursive: true });
      expect(await read()).toBe(VERSION);
    });

    it.each<[string, (lines: string[]) => string]>([
      ['is empty', () => ''],
      ['ends in the middle of a line', (lines) => lines.join('\n').slice(0, -5)],
      ['has no last line break', (lines) => lines.join('\n')],
      ['has an empty line', (lines) => `\n${lines.join('\n')}\n`],
      ['names a file twice', (lines) => `${[...lines, lines[0]].join('\n')}\n`],
      [
        'has a file without a hash',
        (lines) => `${lines.join('\n').replace(/(replies\.py),.*/, '$1,,')}\n`,
      ],
      ['has another kind of hash', (lines) => `${lines.join('\n').replace('sha256', 'md5')}\n`],
      [
        'has a hash that is too short',
        (lines) => `${lines.join('\n').replace(/.,(\d+)/, ',$1')}\n`,
      ],
      ['has no sizes', (lines) => `${lines.join('\n').replace(/,\d+$/gm, ',')}\n`],
      [
        'has a size that is no number',
        (lines) => `${lines.join('\n').replace(/,\d+$/m, ',1e3')}\n`,
      ],
      ['has more fields', (lines) => `${lines.join(',\n')},\n`],
      ['is a list of names', () => 'fuck_data_brokers/__init__.py\n'],
      ['has a name in quotes', (lines) => `"a,b",,\n${lines.join('\n')}\n`],
      ['is not text', (lines) => `${lines.join('\n')}\n\0,,\n`],
    ])('refuses the job when the list %s', async (_what, change) => {
      writeFileSync(join(distInfo, 'RECORD'), change(listLines()));
      await expectRefused(/: the list of its files, RECORD, is damaged\. /);
    });

    it('refuses the job when the list is not in the right character set', async () => {
      const lines = Buffer.from(`${listLines().join('\n')}\n`);
      writeFileSync(
        join(distInfo, 'RECORD'),
        Buffer.concat([lines, Buffer.from('\xff,,\n', 'latin1')]),
      );
      await expectRefused(/RECORD, is damaged/);
    });

    it('refuses the job when only the size in the list is another one', async () => {
      writeList(listLines().map((line) => line.replace(/(replies\.py,.*),\d+$/, '$1,1')));
      await expectRefused(/replies\.py is not the file that was installed/);
    });

    it('refuses the job when the list was cut off between two lines', async () => {
      writeList(listLines().filter((line) => !line.startsWith('fuck_data_brokers/replies.py')));
      await expectRefused(/fuck_data_brokers\/replies\.py was not installed with it/);
    });

    it('refuses the job when the list is missing', async () => {
      rmSync(join(distInfo, 'RECORD'));
      await expectRefused(/RECORD cannot be read \(ENOENT\)/);
    });

    it.each([
      ['beside the folder', () => '../elsewhere'],
      ['by an absolute path', () => join(root, 'elsewhere')],
      ['by a way through the code', () => 'fuck_data_brokers/../../elsewhere'],
      ['by a way back into the code', () => 'fuck_data_brokers/../fuck_data_brokers/__init__.py'],
      ['with an empty part', () => 'fuck_data_brokers//__init__.py'],
      ['with a dot', () => './fuck_data_brokers/__init__.py'],
      ['with a dot in the middle', () => 'fuck_data_brokers/./__init__.py'],
      ['by the name of a folder', () => 'fuck_data_brokers'],
      ['in another package', () => 'other/__init__.py'],
      ['at the top', () => 'elsewhere'],
      ['by a start script that is none', () => '../../bin/../elsewhere'],
      ['under a compiled name outside', () => '../__pycache__/x.pyc'],
    ])('looks for no file that the list names %s, and refuses the job', async (_what, name) => {
      cpSync(join(code, '__init__.py'), join(root, 'elsewhere'));
      const content = readFileSync(join(code, '__init__.py'));
      const hash = createHash('sha256').update(content).digest('base64url');
      writeList([...listLines(), `${name()},sha256=${hash},${String(content.length)}`]);
      await expectRefused(/RECORD, is damaged/);
      rmSync(join(root, 'elsewhere'));
      await expectRefused(/RECORD, is damaged/);
    });
  });

  describe('when METADATA changes while it is read', () => {
    /** What all open files have in common, so that a test can step in while the reader has one. */
    let openFiles: FileHandle;

    beforeEach(async () => {
      // Some systems note the time of a change in steps of a few milliseconds.
      await sleep(20);
      const handle = await open(file);
      openFiles = Object.getPrototypeOf(handle) as FileHandle;
      await handle.close();
    });

    function afterTheFirstRead(change: () => void): void {
      const readChunk = Reflect.get(openFiles, 'read') as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(openFiles, 'read').mockImplementationOnce(async function (
        this: FileHandle,
        ...args
      ) {
        const chunk = await readChunk.apply(this, args);
        change();
        return chunk as never;
      });
    }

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
    ])('refuses it when it %s', async (_what, change) => {
      afterTheFirstRead(change);
      await expect(read()).rejects.toThrow(/METADATA changed while it was read/);
    });

    it('sees a new length also where the time of a change is too coarse to tell', async () => {
      const stat = Reflect.get(openFiles, 'stat') as (...args: unknown[]) => Promise<object>;
      vi.spyOn(openFiles, 'stat').mockImplementation(async function (this: FileHandle, ...args) {
        return Object.assign(await stat.apply(this, args), { ctimeNs: 0n }) as never;
      });
      afterTheFirstRead(() => {
        truncateSync(file, 10);
      });
      await expect(read()).rejects.toThrow(/METADATA changed while it was read/);
    });
  });
});
