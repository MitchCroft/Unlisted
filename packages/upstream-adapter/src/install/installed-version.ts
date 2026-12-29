import { constants, type Dirent } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { parseHeaders, type Headers } from './parse-headers.js';
import { UPSTREAM_PACKAGE } from './upstream-lock.js';

/** Finds out which upstream version is installed. */
export interface InstalledVersionReader {
  /**
   * The full version string, or undefined when upstream is not installed. It fails when there is
   * something but the version is not certain. No job may start in either case.
   */
  read(): Promise<string | undefined>;
}

/**
 * Every name that Python could take for upstream's version files: it ignores case, treats `-`, `_`
 * and `.` alike, and also looks for `.egg-info`, which older tools make.
 */
const ANY_VERSION_FILES = /^fuck[-_.]+data[-_.]+brokers(-.*)?\.(dist|egg)-info$/isu;

/** The one name that pip gives them. */
const VERSION_FILES = /^fuck_data_brokers-([\w.!+]+)\.dist-info$/;

const CODE_FOLDER = 'fuck_data_brokers';

/** The largest one read, METADATA, holds upstream's whole read-me: about 64 KB. */
const MAX_FILE_BYTES = 1024 * 1024;

/**
 * Reads the version from the files that pip installs with the package, without starting a process.
 * The folder is the one that upstream was installed into: what `pip install --target` was given, or
 * the `site-packages` folder of a virtual environment. Jobs must load upstream from that same folder.
 *
 * It opens two files: METADATA, and the code's `__init__.py`, which repeats the version. Neither is
 * trusted. If one is missing, is not an ordinary file or does not agree with the other, that is an
 * error, not a guess, and neither can make the check wait or use much memory. It does not look at the
 * package's other files, so it would not notice if somebody mixed those. A package can also lie about
 * its version: only the hash that pip checks when it installs shows that it is the real one.
 */
export class PackageFolderVersionReader implements InstalledVersionReader {
  constructor(private readonly folder: string) {
    // Jobs start in a person's folder, so there any other path would lead somewhere else.
    if (!isAbsolute(folder)) {
      throw new Error(`The path to upstream's package must be an absolute path, not "${folder}"`);
    }
  }

  async read(): Promise<string | undefined> {
    try {
      return await this.findVersion();
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      const what = `Could not read the installed upstream version in ${this.folder}`;
      throw new Error(`${what}: ${problem}`, { cause: error });
    }
  }

  private async findVersion(): Promise<string | undefined> {
    const entries = await readdir(this.folder, { withFileTypes: true });
    const [versionFiles, ...others] = entries.filter(({ name }) => ANY_VERSION_FILES.test(name));
    if (versionFiles === undefined) return undefined;
    // `pip install --target` never removes those of a version that is already in the folder.
    if (others.length > 0) {
      throw new Error('it holds more than one version. Install upstream into an empty folder');
    }
    const version = VERSION_FILES.exec(versionFiles.name)?.[1];
    if (version === undefined) throw new Error('its version files have an unexpected name');

    const headers = parseHeaders(await this.readFile(versionFiles, 'METADATA'));
    if (headers === undefined) throw new Error('METADATA is not a plain list of headers');
    if (only(headers, 'name') !== UPSTREAM_PACKAGE) {
      throw new Error(`METADATA is not ${UPSTREAM_PACKAGE}'s`);
    }
    if (only(headers, 'version') !== version) throw new Error('it gives two different versions');

    // It can also leave the older code in place, and still say that it installed the new version.
    const codeFolder = entries.find(({ name }) => name === CODE_FOLDER);
    const code = await this.readFile(codeFolder, '__init__.py');
    if (!code.includes(`\nVERSION = '${version}'\n`)) {
      throw new Error('its code is not of the version that METADATA gives');
    }
    return version;
  }

  private async readFile(folder: Dirent | undefined, name: string): Promise<Buffer> {
    // A link is not a folder here either.
    if (folder?.isDirectory() !== true) throw new Error(`${name} is not in an ordinary folder`);
    // Refuses a link, and does not wait for a writer when the file is a named pipe.
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const file = await open(join(this.folder, folder.name, name), flags);
    try {
      const before = await file.stat({ bigint: true });
      if (!before.isFile()) throw new Error(`${name} is not an ordinary file`);
      // `end` is included, so this reads one byte more than is allowed and never the rest.
      const stream = file.createReadStream({ end: MAX_FILE_BYTES, autoClose: false });
      const content = await buffer(stream);
      if (content.length > MAX_FILE_BYTES) throw new Error(`${name} is too large`);
      const after = await file.stat({ bigint: true });
      if (after.ctimeNs !== before.ctimeNs || after.size !== BigInt(content.length)) {
        throw new Error(`${name} changed while it was read`);
      }
      return content;
    } finally {
      await file.close();
    }
  }
}

function only({ fields }: Headers, name: string): string {
  const [field, ...others] = fields.filter((candidate) => candidate.name === name);
  if (field === undefined || others.length > 0) {
    throw new Error(`METADATA must give its ${name} exactly once`);
  }
  return field.value;
}
