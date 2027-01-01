import { fileURLToPath } from 'node:url';
import {
  mailProblemCode,
  type FoundMail,
  type Logger,
  type MailboxLogin,
  type MailboxLook,
  type NotReadBecause,
  type ReplyQuestion,
  type ReplyTextReader,
  type FoundTexts,
  type StopSignal,
} from '@unlisted/core';
import { mailVariables } from '../gateway/mail-variables.js';
import type { JobEnvironmentInput } from '../job-environment.js';
import {
  checkPaths,
  runMailProgram,
  type MailProgram,
  type MailProgramParts,
} from '../mail-program/run-mail-program.js';
import { notUsable, toldBy, TOO_SLOW, withoutAnswer, type Stopped, type Told } from './answer.js';
import { canBeLookedFor } from './mail-ids.js';

export interface ReplyTextReaderParts extends MailProgramParts {
  readonly logger: Logger;
  /** For tests. */
  readonly limits?: ReplyTextLimits;
}

export interface ReplyTextLimits {
  /** For the whole look, also when the server never stops for long. */
  readonly talkMs: number;
  /** For taking one mail apart. */
  readonly mailMs: number;
  /** After that it is killed, in case it does not end by itself. */
  readonly killMs: number;
}

const LIMITS: ReplyTextLimits = { talkMs: 240_000, mailMs: 10_000, killMs: 270_000 };
/** More than one look for replies finds on an ordinary day. The rest is for the next time. */
const MOST_AT_ONCE = 100;

const PROGRAM: MailProgram = {
  script: fileURLToPath(new URL('./read_replies.py', import.meta.url)),
  name: 'the reading of replies',
  folder: 'unlisted-replies-',
  // The program brings at most 12 million letters of text. In JSON, some take two.
  mostOutput: 26_000_000,
};

/** Runs `read_replies.py`: see `runMailProgram`. */
export class SubprocessReplyTextReader implements ReplyTextReader {
  constructor(private readonly parts: ReplyTextReaderParts) {
    checkPaths(parts, 'the reading of replies');
  }

  async read(
    mailbox: MailboxLogin,
    { mailIds, letters }: ReplyQuestion,
    stop: StopSignal,
  ): Promise<FoundTexts> {
    const all = [...new Set(mailIds)];
    const askedFor = all.filter(canBeLookedFor).slice(0, MOST_AT_ONCE);
    const question = {
      mails: askedFor,
      requests: letters.map(({ ref, sentAt, mailIds: ids }) => ({
        ref,
        letters: ids,
        sent: Math.floor(sentAt.getTime() / 1000),
      })),
    };
    const { mails, look } =
      askedFor.length === 0
        ? NOTHING
        : await this.run(mailbox, question, stop, { mailIds: askedFor, letters });
    const placeOf = new Map(askedFor.map((mailId, place) => [mailId, place]));
    const found = all.flatMap((mailId): readonly FoundMail[] => {
      const place = placeOf.get(mailId);
      const because = canBeLookedFor(mailId) ? 'not-reached' : 'odd-id';
      const nothing: FoundMail = { mailId, withThisId: 0, outcome: 'not-read', because };
      return (place === undefined ? undefined : mails.get(place)) ?? [nothing];
    });
    this.logNotRead(found);
    return { ...look, mails: found };
  }

  async signIn(mailbox: MailboxLogin, stop: StopSignal): Promise<MailboxLook> {
    return (await this.run(mailbox, {}, stop, { mailIds: [], letters: [] })).look;
  }

  private async run(
    mailbox: MailboxLogin,
    question: object,
    stop: StopSignal,
    asked: ReplyQuestion,
  ): Promise<Told> {
    const mail = await this.settingsForReading(mailbox);
    const { talkMs, mailMs, killMs } = this.parts.limits ?? LIMITS;
    const limits = { seconds: talkMs / 1000, each: mailMs / 1000 };
    const input = JSON.stringify({ ...question, ...limits });
    const run = { mail, input, killMs, stop };
    const ended = await runMailProgram(this.parts, PROGRAM, run);
    if ('notUsable' in ended) return withoutMail(notUsable(ended.notUsable));
    const { output, code, signal, killedFor } = ended;
    // Without this setting, the first folder is the inbox.
    const folders = mail.FDB_IMAP_FOLDERS?.split(',') ?? ['INBOX'];
    // What it wrote to the error output can hold anything, so it stays here.
    const stopped = killedFor === 'time' ? TOO_SLOW : withoutAnswer(signal ?? code ?? undefined);
    const told = output === '' ? withoutMail(stopped) : toldBy(output, { ...asked, folders });
    this.logStop(told.look);
    return told;
  }

  /** None for sending: the program may use the port for reading, and the one for looking up names. */
  private async settingsForReading(mailbox: MailboxLogin): Promise<JobEnvironmentInput['mail']> {
    const { FDB_IMAP_HOST, FDB_IMAP_PORT, FDB_IMAP_SECURITY, FDB_IMAP_USER, ...others } =
      await mailVariables(mailbox, this.parts.certificates);
    const { FDB_IMAP_FOLDERS, FDB_SMTP_PASS, FDB_MAIL_CA_FILE } = others;
    return {
      ...{ FDB_IMAP_HOST, FDB_IMAP_PORT, FDB_IMAP_SECURITY, FDB_IMAP_USER },
      // As for upstream, which has one password for both. It is the only setting of this name.
      ...{ FDB_SMTP_PASS, FDB_MAIL_CA_FILE },
      ...(FDB_IMAP_FOLDERS === undefined ? {} : { FDB_IMAP_FOLDERS }),
    };
  }

  private logStop({ stopped }: MailboxLook): void {
    if (stopped === undefined) return;
    const { problem, reason, code } = stopped;
    const problemCode = mailProblemCode(problem);
    this.parts.logger.warn('Getting the text of replies stopped', {
      failure: problem,
      reason,
      ...(code === undefined ? {} : { code }),
      ...(problemCode === 'APP-01' ? {} : { problemCode }),
    });
  }

  /** Only how many. What is about something else, or was not reached, is no failure of a mail. */
  private logNotRead(mails: readonly FoundMail[]): void {
    const counts: Partial<Record<NotReadBecause, number>> = {};
    for (const mail of mails) {
      if (mail.outcome !== 'not-read' || !FAILED.has(mail.because)) continue;
      counts[mail.because] = (counts[mail.because] ?? 0) + 1;
    }
    if (Object.keys(counts).length === 0) return;
    this.parts.logger.warn('The text of some mail could not be read', counts);
  }
}

const NOTHING: Told = { mails: new Map(), look: { foldersNotFound: [] } };
const withoutMail = (stopped: Stopped): Told => ({
  mails: new Map(),
  look: { foldersNotFound: [], stopped },
});

const FAILED: ReadonlySet<NotReadBecause> = new Set([
  'not-found',
  'odd-id',
  'too-large',
  'unreadable',
  'refused',
]);
