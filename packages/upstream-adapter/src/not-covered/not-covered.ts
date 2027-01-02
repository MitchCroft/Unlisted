import type { RequestRef } from '@unlisted/core';
import { unexpected } from '../gateway/decisions-refusal.js';
import { askFirst } from '../gateway/decisions-upstream.js';
import type { PersonJob } from '../gateway/job.js';
import { isRecord, own } from '../state/json.js';
import { NOT_COVERED, readList } from './read-list.js';

/**
 * The requests that upstream has no checked way for (docs/research/upstream-findings.md, section 7). Its tools
 * only count them, and only its list for people says which they are. So the list is read when there are some, and
 * that is seldom. It names companies by number here, so that no name goes through a text that the app reads.
 *
 * Fails when the list does not have as many as upstream counts.
 */
export async function listNotCovered(job: PersonJob): Promise<readonly RequestRef[]> {
  const count = await job.run(async (upstream) =>
    countIn(own(await askFirst(upstream, 'fdb_status'), 'by_state')),
  );
  const found = new Set<RequestRef>();
  for (let page = 1, pages = 1; found.size < count && page <= pages; page += 1) {
    const list = readList(await job.runCommand(['list', '--hide', '--page', String(page)]));
    if (list.page !== page) throw unexpected('list');
    for (const ref of list.notCovered) found.add(ref);
    ({ pages } = list);
  }
  if (found.size !== count) throw unexpected('list');
  return [...found];
}

function countIn(byState: unknown): number {
  const count = isRecord(byState) ? (own(byState, NOT_COVERED) ?? 0) : undefined;
  if (typeof count !== 'number' || !Number.isInteger(count)) throw unexpected('fdb_status');
  return count;
}
