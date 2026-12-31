import {
  UpstreamError,
  type ChosenCompanies,
  type PrepareOptions,
  type PrepareResult,
} from '@unlisted/core';
import type { McpSession, ToolArguments } from '../mcp/index.js';
import { decode, isRecord, isString, own, parseJsonRecord } from '../state/json.js';
import { readStateFile } from '../state/state-file.js';
import { isUnsent, takeOutNotChosen } from './chosen-companies.js';
import { ask, askFirst, NoNewListError, requireRecord } from './decisions-upstream.js';
import { refused, unexpected } from './decisions-refusal.js';
import type { OpenedFolder, PersonJob } from './job.js';

/** Upstream asks for a newer list each time, so somebody who has one does not wait long for it. */
const WITH_A_LIST = { minutes: 5, goesOn: true } as const;
/** The most that upstream writes in one call. */
const AT_ONCE = 500;
/** With `AT_ONCE` in each, that is letters for 10,000 brokers. There are about a thousand. */
const MOST_CALLS = 20;

/**
 * Letters that are written stay when a later part fails: they wait like any other, and the next time
 * goes on from there. Upstream never writes a second first letter to a broker.
 *
 * When the public registry does not answer, this goes on with the list that is there, as upstream does
 * when the registry refuses. Nothing is written by then.
 */
export async function prepare(job: PersonJob, options: PrepareOptions): Promise<PrepareResult> {
  try {
    return await prepareOnce(job, options, async (upstream) => {
      const howLong = (await hasBrokerList(job.folder)) ? WITH_A_LIST : undefined;
      // A new person has no list of brokers until this is called, so nobody would get a letter.
      await askFirst(upstream, 'fdb_import_brokers', {}, howLong);
    });
  } catch (error) {
    if (!(error instanceof NoNewListError && error.goesOn)) throw error;
    // This asks the registry only if the list is from before an update, and takes that one in then.
    return prepareOnce(job, options, (upstream) => askFirst(upstream, 'fdb_status'));
  }
}

/** Upstream gives a broker that the person added a key that begins with `me-`. */
async function hasBrokerList({ home }: OpenedFolder): Promise<boolean> {
  const bytes = await readStateFile(home);
  const brokers = bytes && own(parseJsonRecord(decode(bytes)), 'brokers');
  return isRecord(brokers) && Object.keys(brokers).some((key) => !key.startsWith('me-'));
}

/** Runs upstream once. `begin` sees to the list of brokers. */
async function prepareOnce(
  job: PersonJob,
  { brokers, workContacts, letters = Infinity, forms = Infinity }: PrepareOptions,
  begin: (upstream: McpSession) => Promise<unknown>,
): Promise<PrepareResult> {
  if (![letters, forms].every(isCount)) throw refused('this is not a number of letters or forms');
  const type = brokers === 'all' ? '' : brokers;
  return job.run(async (upstream) => {
    const { requests } = await requireRecord(job);
    const known = new Set<string>(requests.map(({ ref }) => ref));
    await begin(upstream);
    const takenOut = await keepToChosen(job, upstream, { brokers, workContacts });

    /** Calls the tool until it wrote as many as asked, or finds no more brokers to write to. */
    const write = async (tool: string, key: string, most: number): Promise<number> => {
      let written = 0;
      for (let call = 0; call < MOST_CALLS; call += 1) {
        const limit = Math.min(most - written, AT_ONCE);
        if (limit === 0) return written;
        const refs = await listed(upstream, tool, key, { limit: String(limit), type });
        // Upstream also lists the forms that it wrote before.
        const added = refs.filter((ref) => !known.has(ref));
        for (const ref of added) known.add(ref);
        written += added.length;
        if (added.length < limit) return written;
      }
      throw new UpstreamError(
        'not-finished',
        `Upstream still wrote more after ${String(MOST_CALLS)} calls to ${tool}, for more brokers than there are`,
      );
    };
    return {
      letters: await write('fdb_write_letters', 'letters', letters),
      forms: await write('fdb_forms', 'forms', forms),
      reminders: (await listed(upstream, 'fdb_chase', 'reminders')).length,
      takenOut,
      notTakenOut: [],
    };
  });
}

/**
 * Tells upstream who is chosen, and takes out what waits for anybody else. Gives how many letters and
 * forms went. Upstream keeps the switch in the person's folder, also when the person moved, so it is told
 * each time. It throws away the unsent first letters to those sellers itself.
 */
async function keepToChosen(
  job: PersonJob,
  upstream: McpSession,
  chosen: ChosenCompanies,
): Promise<number> {
  const before = job.leftRecord().requests.filter(isUnsent);
  const answer = await ask(upstream, 'fdb_business', { on: chosen.workContacts ? 'yes' : 'no' });
  if (own(answer, 'written_to') !== chosen.workContacts) throw unexpected('fdb_business');
  await takeOutNotChosen(job, upstream, job.leftRecord(), chosen);
  const after = new Set(job.leftRecord().requests.map(({ ref }) => ref));
  return before.filter(({ ref }) => !after.has(ref)).length;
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
