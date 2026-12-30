import { isDeepStrictEqual } from 'node:util';
import {
  UpstreamError,
  type RequestRef,
  type UpstreamRecord,
  type UpstreamRequest,
  type WaitingLetter,
} from '@unlisted/core';
import {
  UpstreamMcpError,
  type CallOptions,
  type McpSession,
  type ToolArguments,
} from '../mcp/index.js';
import { isRecord, type JsonRecord } from '../state/json.js';
import { decided, refused, unexpected } from './decisions-refusal.js';
import type { PersonJob } from './job.js';
import { readRecord } from './read-record.js';

/**
 * For work on one letter, form or reply. Every call to upstream can first take in a new broker list,
 * which can change a letter, drop it, or make one that went wait again. So this makes that happen, and
 * only then reads the record that the work goes by. Nobody else can change it: the caller holds the
 * person's lock.
 *
 * What `about` finds has to be the same before and after. Otherwise the person decided about something
 * else than what is there now.
 */
export async function decide<T>(
  job: PersonJob,
  about: (record: UpstreamRecord) => unknown,
  work: (upstream: McpSession, record: UpstreamRecord) => Promise<T>,
): Promise<T> {
  return job.run(async (upstream) => {
    const before = about(await requireRecord(job));
    await askFirst(upstream, 'fdb_status');
    const record = await readRecord(job.folder);
    if (!isDeepStrictEqual(about(record), before)) {
      throw refused(
        "upstream's new broker list changed this request, so it has to be looked at again",
      );
    }
    return work(upstream, record);
  });
}

/** A request with all that waits for it. */
export const requestWithLetters = (
  record: UpstreamRecord,
  ref: RequestRef,
): readonly [UpstreamRequest, readonly WaitingLetter[]] => [
  requestOf(record, ref),
  record.waiting.filter((letter) => letter.ref === ref),
];

/** Upstream would save an empty record for somebody it does not know. */
export async function requireRecord(job: PersonJob): Promise<UpstreamRecord> {
  const record = await readRecord(job.folder);
  if (record.fingerprint === undefined) throw refused('this person has no details yet');
  return record;
}

export function requestOf({ requests }: UpstreamRecord, ref: RequestRef): UpstreamRequest {
  const request = requests.find((each) => each.ref === ref);
  if (request === undefined) throw refused('there is no such request');
  return request;
}

export async function ask(
  upstream: McpSession,
  tool: string,
  args: ToolArguments,
  options?: CallOptions,
): Promise<JsonRecord> {
  const answer = decided(await upstream.callTool(tool, args, options));
  if (!isRecord(answer)) throw unexpected(tool);
  return answer;
}

/** How long the first call of a job may take, and what happens after that. */
interface FirstCall {
  readonly minutes: number;
  /** The caller goes on without a new list. */
  readonly goesOn: boolean;
}

/**
 * Enough for a registry with 14 addresses. The whole job is told to stop after 30 minutes
 * (`JOB_LIMITS` in packages/jobs), so this leaves half of that for the work itself.
 */
const UNTIL_UPSTREAM_GOES_ON: FirstCall = { minutes: 15, goesOn: false };

/**
 * The first call of a job. When upstream takes in a new broker list, it asks a public registry for it,
 * and waits up to a minute for each address of that server before it goes on with the list it came
 * with. If all that takes too long this throws a `NoNewListError`, and what the call would have changed
 * is not saved.
 */
export async function askFirst(
  upstream: McpSession,
  tool: string,
  args: ToolArguments = {},
  { minutes, goesOn }: FirstCall = UNTIL_UPSTREAM_GOES_ON,
): Promise<JsonRecord> {
  try {
    return await ask(upstream, tool, args, { timeoutMs: minutes * 60_000 });
  } catch (error) {
    if (!(error instanceof UpstreamMcpError) || error.failure !== 'timeout') throw error;
    throw new NoNewListError(
      `Upstream was stopped after ${String(minutes)} minutes in ${tool}, in which it can ask the ` +
        'public registry at cppa.ca.gov for its broker list. ' +
        (goesOn ? 'The job goes on with the list that is there. ' : '') +
        'Check that this server can reach the registry',
      goesOn,
    );
  }
}

/** The first call took too long, most likely because the public registry does not answer. */
export class NoNewListError extends UpstreamError {
  constructor(
    message: string,
    readonly goesOn: boolean,
  ) {
    super('not-finished', message, 'BROKERS-01');
  }
}
