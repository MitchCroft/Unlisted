import {
  PROBLEM_CODES,
  PersonFolderError,
  UpstreamError,
  folderProblemCode,
  problemCodeOf,
  type Actor,
  type CredentialStore,
  type Logger,
  type PersonFolders,
  type PersonRepository,
  type ProblemCode,
  type StartCheckAnswer,
  type StartCheckPoint,
  type StartProblem,
  type Timers,
} from '@unlisted/core';
import type { AppConfig } from '../config.js';
import { describeJobLimits } from '../job-isolation/describe-job-limits.js';
import type { JobLimits } from '../job-isolation/find-job-limits.js';
import { whatWentWrong } from '../what-went-wrong.js';
import type { Worker } from '../worker/worker.js';
import { OneLook } from './one-look.js';

export interface StartCheckParts {
  readonly config: Pick<AppConfig, 'baseUrl' | 'isSignInWithoutEncryption' | 'jobIsolation'>;
  readonly folders: Pick<PersonFolders, 'check'>;
  readonly worker: Pick<Worker, 'hasSetUp'>;
  readonly people: Pick<PersonRepository, 'listWithFolder' | 'listWithoutFolder'>;
  /** Only says whether a saved password opens. */
  readonly mailboxes: Pick<CredentialStore, 'listMailConnections'>;
  readonly findJobLimits: () => Promise<JobLimits>;
  /** The one that goes before each job. */
  readonly checkUpstream: () => Promise<void>;
  readonly timers: Timers;
  readonly logger: Logger;
}

/** A point without its name. */
type Finding =
  | { readonly state: 'right' }
  | { readonly state: 'weaker' | 'wrong'; readonly problem: StartProblem }
  | { readonly state: 'not-known'; readonly code: ProblemCode };
const RIGHT: Finding = { state: 'right' };

/**
 * Says whether what the app needs is right, for the admin who has just installed it. Whatever it says, it has
 * looked at in that moment, and it keeps nothing for the next time. A setting that is no use at all, such as a
 * key that is none, never gets here: the app does not start with one.
 */
export class StartCheck {
  private readonly looks;

  constructor(private readonly parts: StartCheckParts) {
    const { timers } = parts;
    this.looks = {
      data: new OneLook(timers, () => this.data()),
      key: new OneLook(timers, () => this.key()),
      limits: new OneLook(timers, () => this.jobLimits()),
      tool: new OneLook(timers, () => this.tool()),
    };
  }

  /** Undefined for whoever is no admin. `openedAt` is the address in the address bar, without the path. */
  async look(actor: Actor, openedAt: string): Promise<StartCheckAnswer | undefined> {
    if (actor.role !== 'admin') return undefined;
    const { baseUrl } = this.parts.config;
    const { looks } = this;
    let hasMailboxes = false;
    const [data, key, limits, tool] = await Promise.all([
      this.orNotKnown('data', looks.data.find()),
      this.orNotKnown(
        'key',
        looks.key.find().then((found) => {
          hasMailboxes = found.hasMailboxes;
          return found.key;
        }),
      ),
      this.orNotKnown('limits', looks.limits.find()),
      this.orNotKnown('tool', looks.tool.find()),
    ]);
    const points: readonly StartCheckPoint[] = [
      { what: 'address', ...this.address(openedAt) },
      { what: 'data', ...data },
      { what: 'key', ...key },
      { what: 'limits', ...limits },
      { what: 'tool', ...tool },
    ];
    for (const point of points) {
      if (point.state !== 'wrong') continue;
      this.parts.logger.warn('An admin looked at the settings, and something is not right', {
        problemCode: point.problem.code,
      });
    }
    return { address: baseUrl, hasMailboxes, points };
  }

  /** One look that fails unexpectedly does not take the others with it, and never counts as right. */
  private async orNotKnown(
    what: StartCheckPoint['what'],
    look: Promise<Finding>,
  ): Promise<Finding> {
    try {
      return await look;
    } catch (error) {
      const fields = whatWentWrong(error);
      this.parts.logger.warn('Something could not be looked at for the check of the settings', {
        ...fields,
        what,
      });
      return { state: 'not-known', code: problemCodeOf(error) };
    }
  }

  private address(openedAt: string): Finding {
    const { baseUrl, isSignInWithoutEncryption } = this.parts.config;
    if (openedAt !== baseUrl) {
      return problem(
        'wrong',
        'ADDRESS-01',
        `You did not open this page at the address in BASE_URL, which is ${baseUrl}. Open Unlisted there. ` +
          'If that address is wrong, change BASE_URL and start Unlisted again.',
      );
    }
    if (!isSignInWithoutEncryption) return RIGHT;
    return problem(
      'weaker',
      'START-26',
      'Whoever can listen in this network can read the passwords that people type. Use an address that ' +
        'begins with https:// as soon as you can.',
    );
  }

  private async data(): Promise<Finding> {
    const { folders, worker } = this.parts;
    // The jobs start only together with the app.
    const startAgain = worker.hasSetUp ? '' : ' Once that is solved, start Unlisted again.';
    try {
      await folders.check();
    } catch (error) {
      if (!(error instanceof PersonFolderError)) throw error;
      return problem('wrong', folderProblemCode(error), `${error.message}.${startAgain}`);
    }
    if (worker.hasSetUp) return RIGHT;
    return problem(
      'wrong',
      'DISK-02',
      'That was so when Unlisted started, and since then it writes no letters. It is right now, so start ' +
        'Unlisted again.',
    );
  }

  private async key(): Promise<{ readonly key: Finding; readonly hasMailboxes: boolean }> {
    const { mailboxes, people } = this.parts;
    const ids = [
      ...(await people.listWithFolder()).map(({ id }) => id),
      ...(await people.listWithoutFolder()),
    ];
    let saved = 0;
    let closed = 0;
    for (const id of ids) {
      for (const { secretState } of await mailboxes.listMailConnections(id)) {
        if (secretState !== 'none') saved += 1;
        if (secretState === 'reconnect') closed += 1;
      }
    }
    if (closed === 0) return { key: RIGHT, hasMailboxes: saved > 0 };
    const detail =
      `This is so for ${closed === saved ? 'every' : 'at least one'} saved mailbox password. If ` +
      'SECRET_KEY was changed by mistake, put the old one back and start Unlisted again. Without the old ' +
      'one, those passwords have to be entered again.';
    return { key: problem('wrong', 'KEY-01', detail), hasMailboxes: true };
  }

  private async jobLimits(): Promise<Finding> {
    const { config, findJobLimits } = this.parts;
    const described = describeJobLimits(await findJobLimits(), config.jobIsolation);
    const { level, message, reason, problemCode } = described;
    if (problemCode === undefined) return RIGHT;
    const because = reason === undefined ? '' : ` The reason: ${reason}.`;
    return problem(level === 'error' ? 'wrong' : 'weaker', problemCode, `${message}.${because}`);
  }

  private async tool(): Promise<Finding> {
    try {
      await this.parts.checkUpstream();
      return RIGHT;
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      const detail = `Until that is solved, no letter is written or sent. ${error.message}.`;
      return problem('wrong', error.problemCode, detail);
    }
  }
}

const problem = (state: 'weaker' | 'wrong', code: ProblemCode, detail: string): Finding => ({
  state,
  problem: { code, sentence: PROBLEM_CODES[code], detail },
});
