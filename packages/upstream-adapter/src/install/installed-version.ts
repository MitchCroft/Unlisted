import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { UpstreamError } from '@unlisted/core';
import {
  compareWithList,
  InstallationProblem,
  readInstalledFile,
  withoutPath,
} from './installed-version-files.js';
import { parseHeaders, type Headers } from './parse-headers.js';
import { UPSTREAM_PACKAGE } from './upstream-lock.js';

/** Finds out which upstream version is installed. */
export interface InstalledVersionReader {
  /**
   * The full version string, or undefined when upstream is not installed. It fails with an
   * `UpstreamError` when there is something but the version is not certain, or a file is not the one that
   * was installed. No job may start in either case.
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

/**
 * Reads the version from the files that pip installs with the package, without starting a process.
 * The folder is the one that upstream was installed into: what `pip install --target` was given, or
 * the `site-packages` folder of a virtual environment. Jobs must load upstream from that same folder.
 *
 * It takes the version from METADATA and from the code's `__init__.py`, which repeats it. Neither is
 * trusted. If one is missing, is not an ordinary file or does not agree with the other, that is an error,
 * not a guess. Then it compares every file that a job can load with the list that pip made when it
 * installed them, so that an installation with parts of another release is an error too. No file can make
 * it wait or use much memory. A package can still lie about its version, and somebody who can change it
 * can change the list: only the hash that pip checks when it installs shows that it is the real one.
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
      if (!(error instanceof InstallationProblem)) throw error;
      throw new UpstreamError(
        'not-finished',
        'Upstream was not started, because something is wrong with its installation: ' +
          `${error.message}. Install it again, into an empty folder`,
      );
    }
  }

  private async findVersion(): Promise<string | undefined> {
    const entries = await this.entries();
    const [versionFiles, ...others] = entries.filter(({ name }) => ANY_VERSION_FILES.test(name));
    if (versionFiles === undefined) return undefined;
    // `pip install --target` never removes those of a version that is already in the folder.
    if (others.length > 0) {
      throw new InstallationProblem('its folder holds more than one version');
    }
    const version = VERSION_FILES.exec(versionFiles.name)?.[1];
    if (version === undefined)
      throw new InstallationProblem('its version files have an unexpected name');

    const headers = parseHeaders(await this.readFile(versionFiles, 'METADATA'));
    if (headers === undefined)
      throw new InstallationProblem('METADATA is not a plain list of headers');
    if (only(headers, 'name') !== UPSTREAM_PACKAGE) {
      throw new InstallationProblem(`METADATA is not ${UPSTREAM_PACKAGE}'s`);
    }
    if (only(headers, 'version') !== version)
      throw new InstallationProblem('it gives two different versions');

    // It can also leave the older code in place, and still say that it installed the new version.
    const codeFolder = entries.find(({ name }) => name === CODE_FOLDER);
    const code = await this.readFile(codeFolder, '__init__.py');
    if (!code.includes(`\nVERSION = '${version}'\n`)) {
      throw new InstallationProblem('its code is not of the version that METADATA gives');
    }
    await compareWithList(this.folder, CODE_FOLDER, versionFiles.name);
    return version;
  }

  private async entries(): Promise<readonly Dirent[]> {
    try {
      return await readdir(this.folder, { withFileTypes: true });
    } catch (error) {
      throw withoutPath(error, 'its folder');
    }
  }

  private async readFile(folder: Dirent | undefined, name: string): Promise<Buffer> {
    // A link is not a folder here either.
    if (folder?.isDirectory() !== true) {
      throw new InstallationProblem(`${name} is not in an ordinary folder`);
    }
    return readInstalledFile(this.folder, `${folder.name}/${name}`);
  }
}

function only({ fields }: Headers, name: string): string {
  const [field, ...others] = fields.filter((candidate) => candidate.name === name);
  if (field === undefined || others.length > 0) {
    throw new InstallationProblem(`METADATA must give its ${name} exactly once`);
  }
  return field.value;
}
