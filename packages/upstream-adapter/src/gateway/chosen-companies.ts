import type { ChosenCompanies, RequestRef, UpstreamRequest } from '@unlisted/core';
import type { McpSession } from '../mcp/index.js';
import { readListedBrokers } from '../state/index.js';
import { isRecord, isString, isStrings, own } from '../state/json.js';
import { isMoreWaitingFor } from './decisions.js';
import { unexpected } from './decisions-refusal.js';
import { ask } from './decisions-upstream.js';
import type { PersonJob } from './job.js';

/**
 * A first letter or form of which nothing went. Not one that bounced, that goes again to a new address,
 * or that the person has a problem with: those are about a company that was written to, or that upstream
 * cannot take out.
 */
export const isUnsent = ({ state, sentAt }: UpstreamRequest): boolean =>
  state === 'draft' && sentAt === undefined;

/** Those of these requests whose company is not chosen. They have to be `isUnsent`. */
export async function notChosen(
  upstream: McpSession,
  home: string,
  unsent: readonly UpstreamRequest[],
  { brokers, workContacts }: ChosenCompanies,
): Promise<readonly UpstreamRequest[]> {
  if (brokers === 'people-search') {
    // Upstream counts no seller of work contact details among them, whatever the switch says.
    const small = await peopleSearch(upstream, unsent);
    return unsent.filter(({ ref }) => !small.has(ref));
  }
  return workContacts ? [] : sellersAmong(home, unsent);
}

/** Those of these requests whose company sells work contact details, or is not on the list any more. */
async function sellersAmong(
  home: string,
  requests: readonly UpstreamRequest[],
): Promise<readonly UpstreamRequest[]> {
  if (requests.length === 0) return [];
  const listed = await readListedBrokers(home);
  return requests.filter(({ brokerKey }) => listed.get(brokerKey)?.sellsWorkContacts !== false);
}

export const isSellerAmong = async (
  home: string,
  requests: readonly UpstreamRequest[],
): Promise<boolean> => (await sellersAmong(home, requests)).length > 0;

/** `fdb_find_brokers` finds what has a text in its name. These find each of about 1,800 in a few calls. */
const TEXTS = ['', ...'e a o i n r s t l c d u p m h g b f y k v w z x j q'.split(' ')];

/**
 * The references of those whose company shows people's details to anyone. Upstream knows the kind of each
 * company and lists at most 50 of them at once, without a way to ask for the next ones. So this asks for
 * those with another text in their name, until every request is in a list, or missing in a whole one.
 */
async function peopleSearch(
  upstream: McpSession,
  requests: readonly UpstreamRequest[],
): Promise<ReadonlySet<string>> {
  const tool = 'fdb_find_brokers';
  const found = new Set<string>();
  let open = requests.map(({ ref, brokerName }) => ({ ref, name: brokerName.toLowerCase() }));
  for (const text of [...TEXTS, ...new Set(open.map(({ name }) => name))]) {
    if (!open.some(({ name }) => name.includes(text))) continue;
    const answer = await ask(upstream, tool, { type: 'people-search', text });
    const [matching, brokers] = [own(answer, 'matching'), own(answer, 'brokers')];
    if (typeof matching !== 'number' || !Array.isArray(brokers)) throw unexpected(tool);
    for (const broker of brokers as readonly unknown[]) {
      const asked = isRecord(broker) ? own(broker, 'requests') : undefined;
      if (!Array.isArray(asked)) throw unexpected(tool);
      for (const request of asked as readonly unknown[]) {
        const ref = isRecord(request) ? own(request, 'ref') : undefined;
        if (!isString(ref)) throw unexpected(tool);
        found.add(ref);
      }
    }
    const isWhole = matching <= brokers.length;
    open = open.filter(({ ref, name }) => !found.has(ref) && !(isWhole && name.includes(text)));
  }
  // Nobody knows the kind of these, so nothing is decided about any of them.
  if (open.length > 0) throw unexpected(tool);
  return found;
}

/**
 * Takes out what `notChosen` finds, one after the other. Upstream can only leave out a company for good,
 * so this takes the company back at once: once it is chosen again, it gets a new letter.
 *
 * Leaves those that are `inDoubt`, because a new letter could be their second one, and gives them back.
 */
export async function takeOutNotChosen(
  job: PersonJob,
  upstream: McpSession,
  chosen: ChosenCompanies,
  inDoubt: ReadonlySet<RequestRef>,
): Promise<readonly RequestRef[]> {
  const { logger } = job;
  const { home } = job.folder;
  const record = job.leftRecord();
  const others = await notChosen(upstream, home, record.requests.filter(isUnsent), chosen);
  const left = others.map(({ ref }) => ref).filter((ref) => inDoubt.has(ref));
  const out = others.filter(({ ref }) => !inDoubt.has(ref));
  if (out.length === 0) return left;
  const leftOut = [...(await readListedBrokers(home)).values()]
    .filter(({ isLeftOut }) => isLeftOut)
    .flatMap(({ names }) => names.map((name) => name.toLowerCase()));

  let [staysLeftOut, stays] = [0, 0];
  for (const request of out) {
    if (isMoreWaitingFor(record, request)) {
      stays += 1;
      continue;
    }
    const [name, ...more] = await skip(upstream, request.ref);
    if (name === undefined || more.length > 0) throw unexpected(SKIP);
    // Upstream takes back every company with this in its name, also one that the person left out.
    const part = name.trim().toLowerCase();
    if (part === '' || leftOut.some((other) => other.includes(part))) {
      staysLeftOut += 1;
      continue;
    }
    try {
      if (!(await skip(upstream, name, 'yes')).includes(name)) throw unexpected(SKIP);
    } catch (error) {
      logger.warn(
        'A company may stay left out, because its letter was taken out and then upstream failed',
        { companies: 1 },
      );
      throw error;
    }
  }
  if (staysLeftOut > 0) {
    logger.info(
      'Some companies stay left out, because the person left out others with their name in theirs',
      { companies: staysLeftOut },
    );
  }
  if (stays > 0) {
    logger.warn(
      'Some first letters to companies that are not chosen could not be taken out, because something else waits for the same company',
      { letters: stays },
    );
  }
  return left;
}

const SKIP = 'fdb_skip_brokers';

/** Gives the names of the companies that it left out, or took back. */
async function skip(upstream: McpSession, text: string, undo?: 'yes'): Promise<readonly string[]> {
  const answer = await ask(upstream, SKIP, undo === undefined ? { text } : { text, undo });
  const names = own(answer, 'brokers');
  if (!isStrings(names) || own(answer, 'skipped_now') !== (undo === undefined)) {
    throw unexpected(SKIP);
  }
  return names;
}
