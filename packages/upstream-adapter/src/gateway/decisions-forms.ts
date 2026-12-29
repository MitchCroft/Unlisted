import { asRequestRef, type FormProblem, type RequestRef, type WaitingForm } from '@unlisted/core';
import { isRecord, isString, own } from '../state/json.js';
import { unexpected } from './decisions-refusal.js';
import { ask, askFirst, decide, requestWithLetters, requireRecord } from './decisions-upstream.js';
import type { PersonJob } from './job.js';

/**
 * Upstream lists the forms only in a call that also writes new ones, for brokers with this in their
 * name. No name has a control character, so it writes none, and it lists all the same.
 */
const NO_BROKER = 'none\u0007';

export async function listForms(job: PersonJob): Promise<readonly WaitingForm[]> {
  return job.run(async (upstream) => {
    await requireRecord(job);
    const answer = await askFirst(upstream, 'fdb_forms', { limit: '1', match: NO_BROKER });
    const forms = own(answer, 'forms');
    if (!Array.isArray(forms)) throw unexpected('fdb_forms');
    return forms.map(toForm);
  });
}

function toForm(form: unknown): WaitingForm {
  const field = (key: string): unknown => (isRecord(form) ? own(form, key) : undefined);
  const [ref, brokerName, page] = [field('ref'), field('broker'), field('form_page')];
  const [enter, asksFor] = [field('enter') ?? {}, field('what_it_asks')];
  const instructions = field('instructions') ?? {};
  // The person types their details into this page. Upstream gives https or nothing.
  const isPage = isString(page) && /^(?:https:\/\/|$)/i.test(page);
  if (!isString(ref) || !isString(brokerName) || !isPage || !isRecord(enter)) {
    throw unexpected('fdb_forms');
  }
  const english = isRecord(instructions) ? own(instructions, 'en') : undefined;
  return {
    ref: asRequestRef(ref),
    brokerName,
    page,
    // Upstream lists what the person left out as empty.
    enter: Object.fromEntries(
      Object.entries(enter).filter(
        (entry): entry is [string, string] => isString(entry[1]) && entry[1] !== '',
      ),
    ),
    ...(isString(asksFor) ? { asksFor } : {}),
    ...(isString(english) ? { instructions: english } : {}),
  };
}

const REPORTS = {
  'demands-id': ['fdb_form_demands_id', {}],
  broken: ['fdb_form_problem', { reason: 'broken' }],
  'asks-for-more': ['fdb_form_problem', { reason: 'details' }],
  'try-again': ['fdb_form_problem', { reason: 'retry' }],
} as const satisfies Record<FormProblem, readonly [tool: string, args: { reason?: string }]>;

export async function reportForm(
  job: PersonJob,
  ref: RequestRef,
  problem: FormProblem,
): Promise<void> {
  const [tool, args] = REPORTS[problem];
  await decide(
    job,
    (record) => requestWithLetters(record, ref),
    async (upstream) => {
      const answer = await ask(upstream, tool, { ref, ...args });
      if (own(answer, 'ref') !== ref) throw unexpected(tool);
    },
  );
}
