import { UpstreamError } from '@unlisted/core';
import { sandboxedCommand, type SandboxCommand, type SandboxedJob } from './command.js';

/** What every job of upstream has in common on this machine. */
export interface SandboxedUpstream {
  /** Absolute path of the system's own Python. */
  readonly python: string;
  /**
   * Absolute path of the folder that upstream is installed in, the same that
   * `PackageFolderVersionReader` reads. See docs/upstream/versioning.md.
   */
  readonly packageFolder: string;
  /**
   * The ports on which the app listens, and the one of its database. No mail server can be on one of
   * them. The sandbox limits ports and not machines, so a job that may use such a port could reach the
   * app or the database on this machine.
   */
  readonly ownPorts: readonly number[];
  /** Whether the operator has accepted weaker protection: see `SandboxedJob`. */
  readonly acceptWeaker: boolean;
  /** For tests: a refusal ends the job. */
  readonly strict?: boolean;
}

/** What a job needs beside the mail servers in its environment. */
export interface JobNeeds {
  /** Upstream asks a public registry for its broker lists. */
  readonly websites: boolean;
}

const WEBSITES = 443;
const NAMES = 53;

const MAIL_PORTS = [
  { what: 'sending', host: 'FDB_SMTP_HOST', port: 'FDB_SMTP_PORT' },
  { what: 'reading', host: 'FDB_IMAP_HOST', port: 'FDB_IMAP_PORT' },
] as const;

/**
 * The command for one job of upstream. What the job may use comes from its environment, which
 * `buildJobEnvironment` made: the ports of its mail servers, and the file with their certificates.
 *
 * Throws an `UpstreamError` for a mail server on a port of the app or its database.
 */
export function upstreamCommand(
  { packageFolder, ownPorts, ...upstream }: SandboxedUpstream,
  run: SandboxedJob['run'],
  environment: Readonly<Record<string, string>>,
  { websites }: JobNeeds = { websites: true },
): SandboxCommand {
  const mailPorts = MAIL_PORTS.flatMap(({ what, host, port }) => {
    const value = environment[port];
    if (value === undefined) {
      // Upstream would choose a port itself, or read it from the name of the server.
      if (environment[host] === undefined) return [];
      throw new Error(`${port} is missing: a job can connect only to a port that is named`);
    }
    if (ownPorts.includes(Number(value))) {
      throw new UpstreamError(
        'refused',
        `Not done: the port for ${what} mail is one that Unlisted or its database uses`,
        'MAILBOX-01',
      );
    }
    return [Number(value)];
  });
  // Upstream takes an empty path as none.
  const certificates = environment['FDB_MAIL_CA_FILE'] ?? '';
  return sandboxedCommand({
    ...upstream,
    run,
    readable: [packageFolder, ...(certificates === '' ? [] : [certificates])],
    ports: [...new Set([...mailPorts, ...(websites ? [WEBSITES] : []), NAMES])],
  });
}
