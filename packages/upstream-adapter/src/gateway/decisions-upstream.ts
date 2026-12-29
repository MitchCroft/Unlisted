import type { RequestRef, UpstreamRecord, UpstreamRequest } from '@unlisted/core';
import type { CallOptions, McpSession, ToolArguments } from '../mcp/index.js';
import { isRecord, type JsonRecord } from '../state/json.js';
import { decided, refused, unexpected } from './decisions-refusal.js';
import type { PersonJob } from './job.js';
import { readRecord } from './read-record.js';

/**
 * For the first call of a job. When upstream updates its broker list, it asks a public registry for
 * it, and waits up to a minute for each address of that server before it uses the list it came with.
 */
export const UPDATES_LIST: CallOptions = { timeoutMs: 5 * 60_000 };

/**
 * For work on one letter, form or reply. Every call to upstream can first update the broker list,
 * which can change a letter, drop it, or make one that went wait again. So this makes that happen, and
 * only then reads the record that the work goes by. Nobody else can change it: the caller holds the
 * person's lock.
 */
export async function decide<T>(
  job: PersonJob,
  work: (upstream: McpSession, record: UpstreamRecord) => Promise<T>,
): Promise<T> {
  return job.run(async (upstream) => {
    await requireRecord(job);
    await ask(upstream, 'fdb_status', {}, UPDATES_LIST);
    return work(upstream, await readRecord(job.folder));
  });
}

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
