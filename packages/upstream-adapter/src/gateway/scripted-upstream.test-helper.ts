import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  asPersonId,
  UpstreamError,
  type PersonFolderError,
  type UpstreamRuns,
} from '@unlisted/core';
import { FakeMailCheck, RecordingLogger, RecordingRuns } from '@unlisted/testing';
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
  jobs = 0;
  /** What the last job was started with. */
  job: JobEnvironmentInput | undefined;
  readonly logger = new RecordingLogger();
  /** Takes everything, until a test says otherwise. */
  readonly mailCheck = new FakeMailCheck();
  /** Why the folder cannot be opened from now on. */
  folderProblem: PersonFolderError | undefined;
  /** The person's folder. */
  readonly home: string;
  /** The folder that it is in, as those of all people are. */
  readonly people: string;
  readonly gateway: SubprocessUpstreamGateway;
  readonly parts: GatewayParts;
  private readonly file: string;

  /** The names of the tools that were called. */
  get toolsCalled(): string[] {
    return this.calls.map(([tool]) => tool);
  }

  constructor(
    cleanUp: (remove: () => void) => void,
    private readonly tools: Readonly<Record<string, Answers>> = {},
    runs: UpstreamRuns = new RecordingRuns(),
  ) {
    this.people = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-scripted-')));
    const home = (this.home = join(this.people, person));
    mkdirSync(home, { mode: 0o700 });
    cleanUp(() => {
      rmSync(this.people, { recursive: true });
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
          try {
            return await work({
              listTools: () => Promise.resolve([]),
              callTool: async (tool, args, options) => this.answer(tool, args, options),
            });
          } catch (error) {
            // As the real client does.
            if (error instanceof UpstreamMcpError || error instanceof UpstreamError) {
              const failure = error instanceof UpstreamError ? error.problem : error.failure;
              this.logger.warn('Upstream job failed', { failure, reason: error.message });
            }
            throw error;
          }
        },
      },
      inherited: {},
      runs,
      logger: this.logger,
      mailCertificates: '/dev/null',
      mailCheck: this.mailCheck,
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
