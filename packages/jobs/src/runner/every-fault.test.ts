import { describe, expect, it } from 'vitest';
import { FAULTS, runWithFaults, type Fault, type Plan } from './fault-model.js';

const METHODS = [
  'claimNext',
  'findOwner',
  'beat',
  'finish',
  'listRunning',
  'failAbandoned',
] as const;

/** Tries each fault at the first calls of each method. Says what went wrong, and what was tried. */
async function tryAll(
  what: Fault['what'],
  planFor: (fault: Fault) => Plan,
): Promise<{ readonly broken: string[]; readonly tried: Set<string> }> {
  const broken: string[] = [];
  const tried = new Set<string>();
  for (const method of METHODS) {
    for (let call = 1; call <= 10; call += 1) {
      const result = await runWithFaults(planFor({ what, method, call }));
      if (!result.reached) break;
      tried.add(method);
      broken.push(...result.broken.map((rule) => `${method} ${String(call)}: ${rule}`));
    }
  }
  return { broken, tried };
}

/**
 * Every order in which one call to the database can go wrong. `runWithFaults` says what is checked:
 * no job runs twice, no two calls of upstream for one person at once, none by a process that lost the
 * job, everything ends, and the queue works afterwards. Two pairs of these are the exceptions that
 * decision 0008 describes, and are allowed there only.
 */
describe('[isolation-rule-4] a database call that is', { timeout: 60_000 }, () => {
  const withoutCrash = METHODS.filter((method) => method !== 'failAbandoned');

  it.each(FAULTS)('%s: one app', async (what) => {
    const { broken, tried } = await tryAll(what, (fault) => ({ apps: 1, faults: [fault] }));
    expect(broken).toEqual([]);
    expect([...tried]).toEqual(withoutCrash);
  });

  it.each(FAULTS)('%s: two apps on one database', async (what) => {
    const { broken, tried } = await tryAll(what, (fault) => ({ apps: 2, faults: [fault] }));
    expect(broken).toEqual([]);
    expect([...tried]).toEqual(withoutCrash);
  });

  it.each(FAULTS)('%s: in the app that comes after a crash', async (what) => {
    const crash = { what: 'crash before', method: 'beat', call: 4 } as const;
    const { broken, tried } = await tryAll(what, (fault) => ({ apps: 1, faults: [crash, fault] }));
    expect(broken).toEqual([]);
    expect([...tried]).toEqual([...METHODS]);
  });
});
