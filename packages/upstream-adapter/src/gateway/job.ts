import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  UpstreamError,
  type CheckedAddresses,
  type Logger,
  type MailboxLogin,
  type MailCheck,
  type MailCheckAnswer,
  type MailCheckQuestion,
  type MailServerCheck,
  type PersonFolders,
  type PersonId,
  type PersonRepository,
  type StopSignal,
  type Timers,
  type UpstreamRecord,
  type UpstreamRequest,
  type UpstreamRuns,
} from '@unlisted/core';
import type { JobEnvironmentInput, MailEnvironment } from '../job-environment.js';
import { UpstreamMcpError, type UpstreamMcpClient } from '../mcp/index.js';
import { isKnownLaw, isKnownPlace } from '../jurisdictions/jurisdictions.js';
import type { UpstreamCommands } from '../not-covered/upstream-commands.js';
import { readPlace, readUpstreamRecord } from '../state/index.js';
import { codeOf } from '../state/state-file.js';
import { MailStop } from './failures.js';
import { mailServersIn } from './mail-servers.js';
import { mailVariables } from './mail-variables.js';
import { settleCopy } from './record-copy.js';
import { WatchedCalls, type FolderSession } from './watched-calls.js';

/** What the real gateway works with. */
export interface GatewayParts {
  readonly folders: Pick<PersonFolders, 'open'>;
  readonly client: Pick<UpstreamMcpClient, 'withSession'>;
  /** For what the tools of upstream do not tell. */
  readonly commands: UpstreamCommands;
  /** The app's own environment. `buildJobEnvironment` picks what a job gets of it. */
  readonly inherited: JobEnvironmentInput['inherited'];
  /** Is told of each call of upstream, and can refuse it. */
  readonly runs: UpstreamRuns;
  /** For failures that end up in a result. One that is thrown is logged by whoever handles it. */
  readonly logger: Logger;
  /**
   * The absolute path of a file with the certificates that mail servers are checked against, beside
   * those of the system. It can be the system's own.
   */
  readonly mailCertificates: string;
  /** Says before each job with a mailbox whether its servers may be used, and at which addresses. */
  readonly mailServers: Pick<MailServerCheck, 'check'>;
  /** Asks a mail server before the first letter of a send. It has to trust the same certificates. */
  readonly mailCheck: MailCheck;
  /** Says whether the person has a consent, before a letter goes and between two letters. */
  readonly people: Pick<PersonRepository, 'find'>;
  /** For the pause between two letters. Its clock has to be one that nobody can set. */
  readonly timers: Timers;
}

/**
 * One person's folder, for one piece of work. It exists only after `PersonFolders` gave that folder,
 * so a method of the gateway cannot forget to ask. Never keep it for the next piece of work.
 */
export class OpenedFolder {
  private constructor(
    /** It is part of no error and no log line, because it names the person. */
    readonly home: string,
    readonly personId: PersonId,
    private readonly folders: GatewayParts['folders'],
  ) {}

  static async open(personId: PersonId, folders: GatewayParts['folders']): Promise<OpenedFolder> {
    return new OpenedFolder(await folders.open(personId), personId, folders);
  }

  /**
   * Looks at the folder itself once more, for example after something in it was missing or could not be
   * used. If the folder is gone, that is the reason, and this throws it. The database is not asked again:
   * upstream may just have ended, and what it left has to be read at once.
   */
  async checkAgain(): Promise<void> {
    await this.folders.open(this.personId, { again: true });
  }
}

/** Those requests of a record whose law upstream needs for a piece of work. */
export type NeedsLawsOf = (record: UpstreamRecord) => readonly UpstreamRequest[];

interface RunOptions {
  readonly needsLawsOf?: NeedsLawsOf;
  readonly mail?: MailEnvironment;
  readonly mailAddresses?: CheckedAddresses;
  /** The place that the person gets by this work, in place of the one in their folder. */
  readonly newPlace?: string;
}

/** What of it decides whether upstream starts. */
type ForStart = { readonly [Key in 'needsLawsOf' | 'newPlace']?: RunOptions[Key] | undefined };

/** One piece of work that starts upstream in one person's folder, and can be told to stop. */
export class PersonJob {
  private calls: WatchedCalls | undefined;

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

  get people(): GatewayParts['people'] {
    return this.parts.people;
  }

  get timers(): Timers {
    return this.parts.timers;
  }

  /**
   * As `run`, and upstream can reach this mailbox. Throws a `MailStop`, and starts nothing, when one of its
   * two servers may not be used.
   *
   * Nor does it start when this version does not have the law of one of `needsLawsOf`. Upstream would stop
   * at that request only after its letter went, or after its mail counts as read.
   */
  async runWithMail<T>(
    mailbox: MailboxLogin,
    needsLawsOf: NeedsLawsOf,
    work: (upstream: FolderSession) => Promise<T>,
  ): Promise<T> {
    const mail = await mailVariables(mailbox, this.parts.mailCertificates);
    const servers = await this.parts.mailServers.check(mailServersIn(mail), this.stop);
    if (!servers.usable) {
      throw new MailStop({ stopped: 'server-not-usable', reason: servers.message });
    }
    return this.run(work, { mail, mailAddresses: servers.addresses, needsLawsOf });
  }

  /** Asks the mail server, and starts nothing in the person's folder. */
  askMailServer(mailbox: MailboxLogin, question: MailCheckQuestion): Promise<MailCheckAnswer> {
    return this.parts.mailCheck.ask(mailbox, question, this.stop);
  }

  /**
   * The record as the last call of `run` left it. Work that goes by what a call did needs this one: by
   * the time that it looks into the folder, another copy can be there. Throws why it cannot be read.
   */
  leftRecord(): UpstreamRecord {
    const left = this.calls?.left;
    if (left === undefined) throw new Error('No call of upstream has ended yet');
    if ('error' in left) throw left.error;
    return left.record;
  }

  /**
   * Runs upstream once, for one or more calls. Settles when its process has ended, also when the job is
   * told to stop.
   *
   * Upstream does not start from a record that the app cannot read. It refuses a damaged one itself,
   * but a file without its requests, or only the copy of an earlier save, is a new person to it.
   *
   * What a mailbox check left behind that was cut off with the app is dealt with first, so no letter goes
   * while there is a copy of the record from before it.
   *
   * Nor does it start for a person whose place this version does not have.
   *
   * It is also never called while the folder has mail settings of upstream's own.
   *
   * `UpstreamRuns` is told of each call, and has heard of the last one when this settles.
   */
  async run<T>(
    work: (upstream: FolderSession) => Promise<T>,
    { mail = {}, mailAddresses, needsLawsOf, newPlace }: RunOptions = {},
  ): Promise<T> {
    const { client, inherited } = this.parts;
    const { home } = this.folder;
    return this.watched(
      (calls) =>
        client
          .withSession(
            { home, mail, inherited, ...(mailAddresses === undefined ? {} : { mailAddresses }) },
            (session) => {
              const watched = calls.around(session);
              return work({
                listTools: (options) => watched.listTools(options),
                callTool: async (...call) => {
                  await refuseOtherMailSettings(home);
                  return watched.callTool(...call);
                },
                interrupt: (why) => watched.interrupt(why),
              });
            },
            this.stop,
          )
          .finally(() => calls.sessionEnded()),
      { needsLawsOf, newPlace },
    );
  }

  /**
   * Runs one command of upstream that only prints something, and gives that. It gets no mailbox. Everything that
   * `run` says about when upstream does not start holds here too. A stop is heeded before it starts: one that is
   * under way ends by itself in a moment.
   */
  async runCommand(args: readonly string[]): Promise<string> {
    const { commands, inherited } = this.parts;
    return this.watched((calls) => {
      if (this.stop.aborted) {
        throw new UpstreamError(
          'not-finished',
          'Upstream was not started: the job was told to stop',
        );
      }
      const job = { home: this.folder.home, mail: {}, inherited };
      return calls.whole(() => commands.output(job, args));
    });
  }

  private async watched<T>(
    work: (calls: WatchedCalls) => Promise<T>,
    { needsLawsOf, newPlace }: ForStart = {},
  ): Promise<T> {
    const { home } = this.folder;
    const calls = new WatchedCalls(this.folder, this.parts.runs);
    this.calls = calls;
    try {
      if (!this.stop.aborted) {
        const { failed } = await settleCopy(this.folder, this.logger);
        if (failed !== undefined) throw failed;
        const record = await readUpstreamRecord(home);
        refuseUnknownPlace(newPlace ?? (await readPlace(home)));
        if (record !== undefined) refuseUnknownLaws(needsLawsOf?.(record) ?? []);
        await refuseOtherMailSettings(home);
      }
      return await work(calls);
    } catch (error) {
      if (!(error instanceof UpstreamMcpError) && !(error instanceof UpstreamError)) throw error;
      await this.folder.checkAgain();
      if (error instanceof UpstreamError) throw error;
      // The client writes this message itself, so it is safe to log.
      const problem = error.failure === 'no-sandbox' ? 'no-sandbox' : 'not-finished';
      throw new UpstreamError(problem, error.message, error.problemCode);
    }
  }
}

function refuseUnknownPlace(place: unknown): void {
  if (place === undefined || isKnownPlace(place)) return;
  throw new UpstreamError(
    'unknown-place',
    'This version of Unlisted does not know the place of the person, so no job was started. Run the newer ' +
      'version again, or have another place chosen',
    'JOB-09',
  );
}

/** Upstream writes a law in every request, so one without is no work of a newer version. */
function refuseUnknownLaws(requests: readonly UpstreamRequest[]): void {
  if (requests.every(({ law }) => law === undefined || isKnownLaw(law))) return;
  throw new UpstreamError(
    'unknown-law',
    'This version of Unlisted does not know the law of a request, so no mail was sent or read. Run the ' +
      'newer version again',
    'JOB-09',
  );
}

/** Where `setup --mail` of upstream saves mail settings. The app gives them to each job instead. */
const OWN_MAIL_SETTINGS = 'mail.json';

async function refuseOtherMailSettings(home: string): Promise<void> {
  try {
    await lstat(join(home, OWN_MAIL_SETTINGS));
  } catch (error) {
    const code = codeOf(error);
    if (code === 'ENOENT') return;
    throw new UpstreamError(
      'disk',
      `The app cannot look for ${OWN_MAIL_SETTINGS} in the person's folder (${code ?? 'unknown error'})`,
    );
  }
  throw new UpstreamError(
    'other-mail-settings',
    `The person's folder has a ${OWN_MAIL_SETTINGS}, which the app never makes. Jobs get their mail ` +
      'settings from the app alone, so no job runs before it is taken away',
  );
}
