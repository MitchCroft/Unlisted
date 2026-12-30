import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asPersonId } from '@unlisted/core';
import { RecordingRuns } from '@unlisted/testing';
import type { CallOptions, ToolArguments, ToolResult } from '../mcp/index.js';
import { fixtureText } from '../state/fixtures.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';

export const person = asPersonId('11111111-1111-4111-8111-111111111111');

export interface EditedState {
  requests: Record<string, Record<string, unknown>>;
  mail: Record<string, unknown>[];
  brokers: Record<string, Record<string, unknown>>;
}

/** What a tool answers. It can also change the record, as upstream does. */
type Answers = (args: ToolArguments, scripted: ScriptedUpstream) => ToolResult;

export const answers =
  (value: unknown): Answers =>
  () => ({ ok: true, value });
export const says =
  (reason: string): Answers =>
  () => ({ ok: false, reason });

/** The real gateway on a recorded folder, with answers that a test writes in place of upstream. */
export class ScriptedUpstream {
  readonly calls: [tool: string, args: ToolArguments][] = [];
  /** How long each call may take, by the name of the tool. */
  readonly timeouts = new Map<string, number | undefined>();
  jobs = 0;
  readonly gateway: SubprocessUpstreamGateway;
  private readonly file: string;

  constructor(
    cleanUp: (remove: () => void) => void,
    private readonly tools: Readonly<Record<string, Answers>> = {},
  ) {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-scripted-')));
    cleanUp(() => {
      rmSync(home, { recursive: true });
    });
    this.file = join(home, 'state.json');
    writeFileSync(this.file, fixtureText('v1228'));
    this.gateway = new SubprocessUpstreamGateway({
      folders: { open: () => Promise.resolve(home) },
      client: {
        withSession: (_job, work) => {
          this.jobs += 1;
          return work({
            listTools: () => Promise.resolve([]),
            callTool: (tool, args, options) => Promise.resolve(this.answer(tool, args, options)),
          });
        },
      },
      inherited: {},
      runs: new RecordingRuns(),
    });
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

  private answer(tool: string, args: ToolArguments = {}, options?: CallOptions): ToolResult {
    this.calls.push([tool, args]);
    this.timeouts.set(tool, options?.timeoutMs);
    return this.tools[tool]?.(args, this) ?? { ok: true, value: {} };
  }
}

export async function failureOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}
