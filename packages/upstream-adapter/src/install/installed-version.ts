/** Finds out which upstream version is installed. */
export interface InstalledVersionReader {
  /** The full version string, or undefined when upstream is not installed. */
  read(): Promise<string | undefined>;
}

export class PythonInstalledVersionReader implements InstalledVersionReader {
  constructor(private readonly python: string) {}

  read(): Promise<string | undefined> {
    return Promise.resolve(this.python);
  }
}
