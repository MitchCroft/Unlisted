import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  UpstreamError,
  type MailboxLogin,
  type MailCheck,
  type MailCheckAnswer,
  type MailCheckQuestion,
  type MailServerCheck,
  type StopSignal,
} from '@unlisted/core';
import { mailServersIn } from '../gateway/mail-servers.js';
import { mailVariables } from '../gateway/mail-variables.js';
import { buildJobEnvironment, type JobEnvironmentInput } from '../job-environment.js';
import { sandboxRefusal, upstreamCommand, type SandboxedUpstream } from '../sandbox/index.js';
import { runToEnd, type Ended } from '../sandbox/run-to-end.js';
import { codeOf } from '../state/state-file.js';
import { isPlainAddress, whomToAskAbout } from './addresses.js';
import { meaningOf, TAKES_NO_PASSWORDS, TOO_SLOW, withoutAnswer, type Meaning } from './answer.js';

export interface MailCheckParts {
  readonly upstream: SandboxedUpstream;
  /** The app's own environment. `buildJobEnvironment` picks what the check gets of it. */
  readonly inherited: JobEnvironmentInput['inherited'];
  /** As `mailCertificates` of the gateway: the check has to trust the servers that a send trusts. */
  readonly certificates: string;
  /** As `mailServers` of the gateway. It is asked again, because some time has passed since a job began. */
  readonly mailServers: Pick<MailServerCheck, 'check'>;
  /** Where the empty folder is made that each check runs in. Never a person's folder. */
  readonly temporaryFolder: string;
  /** For tests. */
  readonly limits?: MailCheckLimits;
}

export interface MailCheckLimits {
  /** For all that is said, also when the server never stops for long. */
  readonly talkMs: number;
  /** After that it is killed, in case it does not end by itself. */
  readonly killMs: number;
}

/** As long as upstream has to connect. */
const LIMITS: MailCheckLimits = { talkMs: 120_000, killMs: 140_000 };
/** The script prints less than 1 KB. */
const MOST_OUTPUT = 64 * 1024;

const SCRIPT = fileURLToPath(new URL('./check_sender.py', import.meta.url));

/** The one that upstream refuses without asking it, because it takes no passwords. */
const OUTLOOK = 'smtp-mail.outlook.com';

/**
 * Runs `check_sender.py` in the sandbox, with a folder of its own. The password is only in the environment
 * of that one process, and the addresses go through its standard input: other users of the machine can
 * read a command line.
 */
export class SubprocessMailCheck implements MailCheck {
  constructor(private readonly parts: MailCheckParts) {
    const { upstream, certificates, temporaryFolder } = parts;
    for (const path of [upstream.packageFolder, certificates, temporaryFolder]) {
      if (!isAbsolute(path)) {
        throw new Error('Each path that a check of a mail server gets must be an absolute path');
      }
    }
  }

  async ask(
    mailbox: MailboxLogin,
    { from, to: all }: MailCheckQuestion,
    stop: StopSignal,
  ): Promise<MailCheckAnswer> {
    const mail = await this.settingsForSending(mailbox);
    if (!isPlainAddress(from)) {
      return {
        outcome: 'not-asked',
        reason: "the person's own address has characters that not every mail server takes",
      };
    }
    const { to, leftOut } = whomToAskAbout(all);
    const answer =
      // As the job would get it: without a space around it, and in small letters.
      mail.FDB_SMTP_HOST === OUTLOOK
        ? TAKES_NO_PASSWORDS
        : await this.talk(mail, { from, to }, stop);
    return { ...answer, leftOut };
  }

  /** None for reading: the check may use the port for sending, and the one for looking up names. */
  private async settingsForSending(mailbox: MailboxLogin): Promise<JobEnvironmentInput['mail']> {
    const { FDB_SMTP_HOST, FDB_SMTP_PORT, FDB_SMTP_SECURITY, FDB_SMTP_USER, ...others } =
      await mailVariables(mailbox, this.parts.certificates);
    const { FDB_SMTP_PASS, FDB_MAIL_CA_FILE } = others;
    return {
      ...{ FDB_SMTP_HOST, FDB_SMTP_PORT, FDB_SMTP_SECURITY, FDB_SMTP_USER, FDB_SMTP_PASS },
      FDB_MAIL_CA_FILE,
    };
  }

  private async talk(
    mail: JobEnvironmentInput['mail'],
    { from, to }: MailCheckQuestion,
    stop: StopSignal,
  ): Promise<Meaning> {
    if (stop.aborted) throw toldToStop();
    const servers = await this.parts.mailServers.check(mailServersIn(mail), stop);
    if (!servers.usable) return notUsable(servers.message);
    const { talkMs, killMs } = this.parts.limits ?? LIMITS;
    const input = JSON.stringify({ sender: from, addresses: to, seconds: talkMs / 1_000 });
    const folder = await this.makeFolder();
    try {
      const environment = buildJobEnvironment({
        home: folder,
        mail,
        mailAddresses: servers.addresses,
        inherited: this.parts.inherited,
      });
      const run = { kind: 'script', name: SCRIPT, arguments: [] } as const;
      const needs = { websites: false };
      const command = upstreamCommand(this.parts.upstream, run, environment, needs);
      const options = {
        folder,
        environment,
        input,
        timeoutMs: killMs,
        stop,
        mostOutput: MOST_OUTPUT,
      };
      const ended = await runToEnd(command, options).catch((error: unknown): never => {
        // Node quotes what it refuses, which can be the password, so its error is dropped.
        const why = codeOf(error) ?? 'unknown error';
        const message = `Could not start the check of the mail server: ${why}`;
        throw new UpstreamError('not-finished', message, 'JOB-02');
      });
      if (ended.killedFor === 'stop') throw toldToStop();
      return whatCameOut(ended, to);
    } finally {
      await onDisk('remove the folder of', () => rm(folder, { recursive: true, force: true }));
    }
  }

  private makeFolder(): Promise<string> {
    return onDisk('make a folder for', async () => {
      // The launcher takes only a path without a link in it.
      const parent = await realpath(this.parts.temporaryFolder);
      return mkdtemp(join(parent, 'unlisted-check-'));
    });
  }
}

/** An error of Node names the path, so only its code is passed on. */
async function onDisk<T>(what: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const why = codeOf(error) ?? 'unknown error';
    const message = `The app cannot ${what} the check of the mail server (${why})`;
    throw new UpstreamError('disk', message, 'DISK-01');
  }
}

function whatCameOut(
  { code, signal, output, problem, killedFor }: Ended,
  to: readonly string[],
): Meaning {
  // It prints its answer in one piece, and then has only to say goodbye.
  if (output !== '') return meaningOf(output, to);
  if (killedFor === 'time') return TOO_SLOW;
  const refusal = sandboxRefusal(code, problem);
  if (refusal !== undefined) {
    throw new UpstreamError(
      'no-sandbox',
      `The job was not started, because it could not be limited: ${refusal.reason}`,
      refusal.outcome === 'no-support' ? 'JOB-01' : 'JOB-02',
    );
  }
  // What it wrote to the error output can hold anything, so it stays here.
  return withoutAnswer(signal ?? code ?? undefined);
}

const notUsable = (reason: string): Meaning => ({
  outcome: 'stopped',
  problem: 'server-not-usable',
  reason,
  refused: [],
});

const toldToStop = (): UpstreamError =>
  new UpstreamError('not-finished', 'The check of the mail server was told to stop');
