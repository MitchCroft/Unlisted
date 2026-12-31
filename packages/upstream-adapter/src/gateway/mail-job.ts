import {
  describeError,
  mailProblemCode,
  PersonFolderError,
  UpstreamError,
  type JobHold,
  type Logger,
} from '@unlisted/core';
import type { McpSession } from '../mcp/index.js';
import type { JsonRecord } from '../state/json.js';
import { askFirst } from './decisions-upstream.js';
import { MailStop, type MailFailure } from './failures.js';

// What sending and reading mail have in common: both call upstream more than once, and give most
// failures as a result.

/** Goes before every call of upstream. After a no, there are no more calls. */
export async function confirm(hold: JobHold): Promise<void> {
  if (await hold.confirm()) return;
  throw new MailStop({
    stopped: 'interrupted',
    reason: 'the job was told to stop, or another one has the person by now',
  });
}

/**
 * Makes upstream take in a new broker list, if it has one, before anything is compared. Gives the
 * answer of `fdb_status`.
 */
export async function beginWithMail(upstream: McpSession, hold: JobHold): Promise<JsonRecord> {
  await confirm(hold);
  try {
    return await askFirst(upstream, 'fdb_status');
  } catch (error) {
    if (error instanceof UpstreamError && (error.problem === 'busy' || error.problem === 'disk')) {
      const stopped = error.problem === 'busy' ? 'busy' : 'disk-full';
      throw new MailStop({ stopped, reason: error.message });
    }
    throw error;
  }
}

/** The app told the job to stop, and so upstream did not start or did not finish. */
export const isToldToStop = (error: unknown, { stop }: JobHold): boolean =>
  stop.aborted && error instanceof UpstreamError && error.problem === 'not-finished';

/** Logs what stopped the work, each failure once. */
export class MailLog {
  private readonly logged = new Set<string>();

  constructor(
    private readonly logger: Logger,
    /** What is written first, such as "Sending mail stopped". */
    private readonly message: string,
  ) {}

  /**
   * `isLogged` is for an error that came out of a session of upstream. The client has logged it then,
   * unless it is of a kind that the client does not know.
   */
  add(error: unknown, isLogged = false): void {
    // `MailServerCheck` has logged why.
    if (error instanceof MailStop && error.failure.stopped === 'server-not-usable') return;
    const fields = describe(error);
    const key = JSON.stringify(fields);
    if (this.logged.has(key)) return;
    this.logged.add(key);
    if (isLogged && error instanceof UpstreamError) return;
    this.logger.warn(this.message, fields);
  }
}

/** Only the app's own errors have a text that is safe. */
function describe(error: unknown): Readonly<Record<string, unknown>> {
  if (error instanceof MailStop) {
    const { stopped, reason, code }: MailFailure = error.failure;
    const problemCode = mailProblemCode(stopped);
    return {
      ...(error.cause === undefined ? {} : describeError(error.cause)),
      failure: stopped,
      reason,
      ...(code === undefined ? {} : { code }),
      ...(problemCode === 'APP-01' ? {} : { problemCode }),
    };
  }
  if (error instanceof UpstreamError || error instanceof PersonFolderError) {
    return { failure: error.problem, reason: error.message };
  }
  return { failure: 'error', ...describeError(error) };
}
