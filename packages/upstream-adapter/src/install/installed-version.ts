import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** Finds out which upstream version is installed. */
export interface InstalledVersionReader {
  /** The full version string, or undefined when upstream is not installed. */
  read(): Promise<string | undefined>;
}

const SCRIPT = `
from importlib import metadata
try:
    print(metadata.version('fuck-data-brokers'))
except metadata.PackageNotFoundError:
    pass
`;

const run = promisify(execFile);

/**
 * Asks a Python interpreter for the version in the package's metadata, without importing or running
 * upstream. It must be the interpreter that runs the jobs. `-I` keeps the current folder, the user's
 * own packages and Python's environment variables out of the answer, and the environment is empty,
 * so none of the app's secrets reach the subprocess.
 */
export class PythonInstalledVersionReader implements InstalledVersionReader {
  constructor(private readonly python: string) {}

  async read(): Promise<string | undefined> {
    try {
      const { stdout } = await run(this.python, ['-I', '-c', SCRIPT], { env: {}, timeout: 30_000 });
      const version = stdout.trim();
      return version === '' ? undefined : version;
    } catch (error) {
      throw new Error(`Could not read the installed upstream version with ${this.python}`, {
        cause: error,
      });
    }
  }
}
