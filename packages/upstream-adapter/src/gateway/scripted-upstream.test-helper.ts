import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  asPersonId,
  UpstreamError,
  type PersonFolderError,
  type UpstreamRuns,
} from '@unlisted/core';
import {
  FakeMailCheck,
  FakeTimers,
  peopleWhoAgreed,
  RecordingLogger,
  RecordingRuns,
} from '@unlisted/testing';
import type { JobEnvironmentInput } from '../job-environment.js';
import {
  UpstreamMcpError,
  type CallOptions,
  type ToolArguments,
  type ToolResult,
} from '../mcp/index.js';
import { fixtureText } from '../state/fixtures.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import type { GatewayParts } from './job.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';

export const person = asPersonId('11111111-1111-4111-8111-111111111111');

export interface EditedState {
  requests: Record<string, Record<string, unknown>>;
  mail: Record<string, unknown>[];
  brokers: Record<string, Record<string, unknown>>;
}

/** What a tool answers. It can also change the record, as upstream does. */
export type Answers = (
  args: ToolArguments,
  scripted: ScriptedUpstream,
) => ToolResult | Promise<ToolResult>;

export const answers =
  (value: unknown): Answers =>
  () => ({ ok: true, value });
export const says =
  (reason: string): Answers =>
  () => ({ ok: false, reason });

/** What upstream says to a choice when a test does not say otherwise. */
const DOES_AS_TOLD: Answers = ({ on }) => ({ ok: true, value: { written_to: on === 'yes' } });

/** The real gateway on a recorded folder, with answers that a test writes in place of upstream. */
export class ScriptedUpstream {
  readonly calls: [tool: string, args: ToolArguments][] = [];
  /** How long each call may take, by the name of the tool. */
  readonly timeouts = new Map<string, number | undefined>();
  /** What each command of upstream was told that is no call of a tool. */
  readonly commands: (readonly string[])[] = [];
  /** What those commands print, in their order. */
  pages: readonly string[] = [];
  jobs = 0;
  /** What the last job was started with. */
  job: JobEnvironmentInput | undefined;
  readonly logger = new RecordingLogger();
  /** Takes everything, until a test says otherwise. */
  readonly mailCheck = new FakeMailCheck();
  readonly people = peopleWhoAgreed(person);
  /** They stand still until a test lets time pass, for example with `waitsBetweenLetters`. */
  readonly timers = new FakeTimers();
  /** Goes before every letter of a call but the first, where upstream waits. */
  betweenLetters: (() => Promise<void>) | undefined;
  /** Upstream got an interrupt from the app during the last call. */
  isInterrupted = false;
  /** The app gave up the last call, whether or not upstream heard of it. */
  isGivenUp = false;
  /** Right before an interrupt goes out. */
  beforeInterrupt: () => void = () => undefined;
  /** The system lets the app send no signal to upstream. */
  refusesSignals = false;
  /** Why the folder cannot be opened from now on. */
  folderProblem: PersonFolderError | undefined;
  /** The person's folder. */
  readonly home: string;
  /** The folder that it is in, as those of all people are. */
  readonly peopleDirectory: string;
  readonly gateway: SubprocessUpstreamGateway;
  readonly parts: GatewayParts;
  private readonly file: string;
  private stoodStill = 0;

  /** The names of the tools that were called. */
  get toolsCalled(): string[] {
    return this.calls.map(([tool]) => tool);
  }

  constructor(
    cleanUp: (remove: () => void) => void,
    private readonly tools: Readonly<Record<string, Answers>> = {},
    runs: UpstreamRuns = new RecordingRuns(),
  ) {
    this.peopleDirectory = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-scripted-')));
    const home = (this.home = join(this.peopleDirectory, person));
    mkdirSync(home, { mode: 0o700 });
    cleanUp(() => {
      rmSync(this.peopleDirectory, { recursive: true });
    });
    this.file = join(home, 'state.json');
    writeFileSync(this.file, fixtureText('v1228'));
    this.parts = {
      folders: {
        open: () =>
          this.folderProblem === undefined
            ? Promise.resolve(home)
            : Promise.reject(this.folderProblem),
      },
      client: {
        withSession: async (job, work) => {
          this.jobs += 1;
          this.job = job;
          let cutOff: ((why: Error) => void) | undefined;
          let ended: Promise<unknown> = Promise.resolve();
          try {
            return await work({
              listTools: () => Promise.resolve([]),
              callTool: async (tool, args, options) => {
                this.isInterrupted = this.isGivenUp = false;
                const answer = (async () => this.answer(tool, args, options))();
                ended = answer.catch(() => undefined);
                const interrupted = new Promise<never>((_resolve, reject) => (cutOff = reject));
                return Promise.race([answer, interrupted]).finally(() => (cutOff = undefined));
              },
              interrupt: (why) => {
                if (cutOff === undefined) return false;
                this.beforeInterrupt();
                this.isGivenUp = true;
                this.isInterrupted = !this.refusesSignals;
                cutOff(why);
                return this.isInterrupted;
              },
            });
          } catch (error) {
            // As the real client does.
            if (error instanceof UpstreamMcpError || error instanceof UpstreamError) {
              const failure = error instanceof UpstreamError ? error.problem : error.failure;
              this.logger.warn('Upstream job failed', { failure, reason: error.message });
            }
            throw error;
          } finally {
            await ended;
          }
        },
      },
      commands: {
        output: (_job, args) => {
          this.commands.push(args);
          return Promise.resolve(this.pages[this.commands.length - 1] ?? '');
        },
      },
      inherited: {},
      runs,
      logger: this.logger,
      mailCertificates: '/dev/null',
      mailServers: mailServersOnLoopback(),
      mailCheck: this.mailCheck,
      people: this.people,
      timers: {
        now: () => this.timers.now() + this.stoodStill,
        after: (milliseconds, callback) => this.timers.after(milliseconds, callback),
      },
    };
    this.gateway = new SubprocessUpstreamGateway(this.parts);
  }

  /** For `fdb_status`: a new broker list changes the record. */
  static readonly newList =
    (change: (state: EditedState) => void): Answers =>
    (_args, { edit }) => {
      edit(change);
      return { ok: true, value: {} };
    };

  /** Changes the record by hand. */
  readonly edit = (change: (state: EditedState) => void): void => {
    const state = JSON.parse(readFileSync(this.file, 'utf8')) as EditedState;
    change(state);
    writeFileSync(this.file, JSON.stringify(state));
  };

  /** Puts any text in place of the record, and gives the text that was there. */
  replaceRecord(text: string): string {
    const before = readFileSync(this.file, 'utf8');
    this.writeRecord(text);
    return before;
  }

  writeRecord(text: string): void {
    writeFileSync(this.file, text);
  }

  /** The app does nothing for so long, and then notices how late it is. */
  standStill(milliseconds: number): void {
    this.stoodStill += milliseconds;
  }

  /** As for a new person. */
  removeRecord(): void {
    rmSync(this.file);
  }

  private answer(
    tool: string,
    args: ToolArguments = {},
    options?: CallOptions,
  ): ToolResult | Promise<ToolResult> {
    this.calls.push([tool, args]);
    this.timeouts.set(tool, options?.timeoutMs);
    const tools: Readonly<Record<string, Answers>> = { fdb_business: DOES_AS_TOLD, ...this.tools };
    return tools[tool]?.(args, this) ?? { ok: true, value: {} };
  }
}

export async function failureOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}
