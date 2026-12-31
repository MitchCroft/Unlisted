import { fileURLToPath } from 'node:url';
import type {
  MailboxLogin,
  MailCheck,
  MailCheckAnswer,
  MailCheckQuestion,
  MailServerCheck,
  StopSignal,
} from '@unlisted/core';
import { mailServersIn } from '../gateway/mail-servers.js';
import { mailVariables } from '../gateway/mail-variables.js';
import type { JobEnvironmentInput } from '../job-environment.js';
import {
  checkPaths,
  runMailProgram,
  type MailProgram,
  type MailProgramParts,
} from '../mail-program/run-mail-program.js';
import type { Ended } from '../sandbox/run-to-end.js';
import { isPlainAddress, whomToAskAbout } from './addresses.js';
import { meaningOf, TAKES_NO_PASSWORDS, TOO_SLOW, withoutAnswer, type Meaning } from './answer.js';

export interface MailCheckParts extends MailProgramParts {
  /** As `mailServers` of the gateway. It is asked again, because some time has passed since a job began. */
  readonly mailServers: Pick<MailServerCheck, 'check'>;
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

const PROGRAM: MailProgram = {
  script: fileURLToPath(new URL('./check_sender.py', import.meta.url)),
  name: 'the check of the mail server',
  folder: 'unlisted-check-',
  // The script prints less than 1 KB.
  mostOutput: 64 * 1024,
};

/** The one that upstream refuses without asking it, because it takes no passwords. */
const OUTLOOK = 'smtp-mail.outlook.com';

/** Runs `check_sender.py`: see `runMailProgram`. */
export class SubprocessMailCheck implements MailCheck {
  constructor(private readonly parts: MailCheckParts) {
    checkPaths(parts, 'a check of a mail server');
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
    const servers = await this.parts.mailServers.check(mailServersIn(mail), stop);
    if (!servers.usable) return notUsable(servers.message);
    const { talkMs, killMs } = this.parts.limits ?? LIMITS;
    const input = JSON.stringify({ sender: from, addresses: to, seconds: talkMs / 1_000 });
    const run = { mail, mailAddresses: servers.addresses, input, killMs, stop };
    return whatCameOut(await runMailProgram(this.parts, PROGRAM, run), to);
  }
}

function whatCameOut({ code, signal, output, killedFor }: Ended, to: readonly string[]): Meaning {
  // It prints its answer in one piece, and then has only to say goodbye.
  if (output !== '') return meaningOf(output, to);
  // What it wrote to the error output can hold anything, so it stays here.
  return killedFor === 'time' ? TOO_SLOW : withoutAnswer(signal ?? code ?? undefined);
}

const notUsable = (reason: string): Meaning => ({
  outcome: 'stopped',
  problem: 'server-not-usable',
  reason,
  refused: [],
});
