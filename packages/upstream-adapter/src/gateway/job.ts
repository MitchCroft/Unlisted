import {
  UpstreamError,
  type Logger,
  type PersonFolders,
  type PersonId,
  type StopSignal,
} from '@unlisted/core';
import type { JobEnvironmentInput, MailEnvironment } from '../job-environment.js';
import { UpstreamMcpError, type McpSession, type UpstreamMcpClient } from '../mcp/index.js';
import { readUpstreamRecord } from '../state/index.js';

/** What the real gateway works with. */
export interface GatewayParts {
  readonly folders: Pick<PersonFolders, 'open'>;
  readonly client: Pick<UpstreamMcpClient, 'withSession'>;
  /** The app's own environment. `buildJobEnvironment` picks what a job gets of it. */
  readonly inherited: JobEnvironmentInput['inherited'];
  /** For failures that end up in a result. One that is thrown is logged by whoever handles it. */
  readonly logger: Logger;
  /**
   * The absolute path of a file with the certificates that mail servers are checked against, beside
   * those of the system. It can be the system's own.
   */
  readonly mailCertificates: string;
}

/**
 * One person's folder, for one piece of work. It exists only after `PersonFolders` gave that folder,
 * so a method of the gateway cannot forget to ask. Never keep it for the next piece of work.
 */
export class OpenedFolder {
  private constructor(
    /** It is part of no error and no log line, because it names the person. */
    readonly home: string,
    private readonly personId: PersonId,
    private readonly folders: GatewayParts['folders'],
  ) {}

  static async open(personId: PersonId, folders: GatewayParts['folders']): Promise<OpenedFolder> {
    return new OpenedFolder(await folders.open(personId), personId, folders);
  }

  /**
   * Asks for the folder once more, after something in it was missing or could not be used. If the
   * folder itself is gone, that is the reason, and this throws it.
   */
  async checkAgain(): Promise<void> {
    await this.folders.open(this.personId);
  }
}

/** One piece of work that starts upstream in one person's folder, and can be told to stop. */
export class PersonJob {
  private constructor(
    readonly folder: OpenedFolder,
    private readonly parts: GatewayParts,
    private readonly stop: StopSignal,
  ) {}

  static async start(
    personId: PersonId,
    parts: GatewayParts,
    stop: StopSignal,
  ): Promise<PersonJob> {
    return new PersonJob(await OpenedFolder.open(personId, parts.folders), parts, stop);
  }

  get logger(): Logger {
    return this.parts.logger;
  }

  /**
   * Runs upstream once, for one or more calls. Settles when its process has ended, also when the job is
   * told to stop.
   *
   * Upstream does not start from a record that the app cannot read. It refuses a damaged one itself,
   * but a file without its requests, or only the copy of an earlier save, is a new person to it.
   */
  async run<T>(work: (upstream: McpSession) => Promise<T>, mail: MailEnvironment = {}): Promise<T> {
    const { client, inherited } = this.parts;
    const { home } = this.folder;
    try {
      if (!this.stop.aborted) await readUpstreamRecord(home);
      return await client.withSession({ home, mail, inherited }, work, this.stop);
    } catch (error) {
      if (!(error instanceof UpstreamMcpError) && !(error instanceof UpstreamError)) throw error;
      await this.folder.checkAgain();
      if (error instanceof UpstreamError) throw error;
      // The client writes this message itself, so it is safe to log.
      throw new UpstreamError('not-finished', error.message);
    }
  }
}
