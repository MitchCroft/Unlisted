/** Finds out which upstream version is installed. */
export interface InstalledVersionReader {
  /** The full version string, or undefined when upstream is not installed. */
  read(): Promise<string | undefined>;
}

/** Reads the version from the files in the folder that upstream was installed into. */
export class PackageFolderVersionReader implements InstalledVersionReader {
  constructor(private readonly folder: string) {}

  read(): Promise<string | undefined> {
    // Not written yet.
    return Promise.resolve(this.folder === '' ? this.folder : undefined);
  }
}
