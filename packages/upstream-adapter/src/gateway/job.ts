import { UpstreamError, type PersonFolders, type PersonId } from '@unlisted/core';
import type { JobEnvironmentInput, MailEnvironment } from '../job-environment.js';
import { UpstreamMcpError, type McpSession, type UpstreamMcpClient } from '../mcp/index.js';

/** What the real gateway works with. */
export interface GatewayParts {
  readonly folders: Pick<PersonFolders, 'open'>;
  readonly client: Pick<UpstreamMcpClient, 'withSession'>;
  /** The app's own environment. `buildJobEnvironment` picks what a job gets of it. */
  readonly inherited: JobEnvironmentInput['inherited'];
}

/**
 * One piece of work in one person's folder. It exists only after `PersonFolders` gave that folder, so
 * a method of the gateway cannot forget to ask. Never keep it for the next piece of work.
 */
export class PersonJob {
  private constructor(
    /** The person's folder. It is part of no error and no log line, because it names the person. */
    readonly home: string,
    private readonly personId: PersonId,
    private readonly parts: GatewayParts,
  ) {}

  static async start(personId: PersonId, parts: GatewayParts): Promise<PersonJob> {
    return new PersonJob(await parts.folders.open(personId), personId, parts);
  }

  /**
   * Asks for the folder once more, after something in it was missing or could not be used. If the
   * folder itself is gone, that is the reason, and this throws it.
   */
  async checkFolderAgain(): Promise<void> {
    await this.parts.folders.open(this.personId);
  }

  /** Runs upstream once, for one or more calls. Settles when its process has ended. */
  async run<T>(work: (upstream: McpSession) => Promise<T>, mail: MailEnvironment = {}): Promise<T> {
    const { client, inherited } = this.parts;
    try {
      return await client.withSession({ home: this.home, mail, inherited }, work);
    } catch (error) {
      if (!(error instanceof UpstreamMcpError)) throw error;
      await this.checkFolderAgain();
      // The client writes this message itself, so it is safe to log.
      throw new UpstreamError('not-finished', error.message);
    }
  }
}
