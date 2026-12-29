import type { PrepareOptions, PrepareResult } from '@unlisted/core';
import type { McpSession, ToolArguments } from '../mcp/index.js';
import { isRecord, isString, own } from '../state/json.js';
import { ask, requireRecord, UPDATES_LIST } from './decisions-upstream.js';
import { refused, unexpected } from './decisions-refusal.js';
import type { PersonJob } from './job.js';

/** The most that upstream writes in one call. */
const AT_ONCE = 500;

/**
 * Letters that are written stay when a later part fails: they wait like any other, and the next time
 * goes on from there. Upstream never writes a second first letter to a broker.
 */
export async function prepare(
  job: PersonJob,
  { brokers, letters = Infinity, forms = Infinity }: PrepareOptions,
): Promise<PrepareResult> {
  if (![letters, forms].every(isCount)) throw refused('this is not a number of letters or forms');
  const type = brokers === 'all' ? '' : brokers;
  return job.run(async (upstream) => {
    const { requests } = await requireRecord(job);
    const known = new Set<string>(requests.map(({ ref }) => ref));
    // A new person has no list of brokers until this is called, so nobody would get a letter.
    await ask(upstream, 'fdb_import_brokers', {}, UPDATES_LIST);

    /** Calls the tool until it wrote as many as asked, or finds no more brokers to write to. */
    const write = async (tool: string, key: string, most: number): Promise<number> => {
      for (let written = 0; ;) {
        const limit = Math.min(most - written, AT_ONCE);
        if (limit === 0) return written;
        const refs = await listed(upstream, tool, key, { limit: String(limit), type });
        // Upstream also lists the forms that it wrote before.
        const added = refs.filter((ref) => !known.has(ref));
        for (const ref of added) known.add(ref);
        written += added.length;
        if (added.length < limit) return written;
      }
    };
    return {
      letters: await write('fdb_write_letters', 'letters', letters),
      forms: await write('fdb_forms', 'forms', forms),
      reminders: (await listed(upstream, 'fdb_chase', 'reminders')).length,
    };
  });
}

const isCount = (most: number): boolean =>
  most === Infinity || (Number.isSafeInteger(most) && most >= 0);

/** The references of what a tool lists under this key. */
async function listed(
  upstream: McpSession,
  tool: string,
  key: string,
  args: ToolArguments = {},
): Promise<readonly string[]> {
  const items = own(await ask(upstream, tool, args), key);
  if (!Array.isArray(items)) throw unexpected(tool);
  return items.map((item: unknown) => {
    const ref = isRecord(item) ? own(item, 'ref') : undefined;
    if (!isString(ref)) throw unexpected(tool);
    return ref;
  });
}
