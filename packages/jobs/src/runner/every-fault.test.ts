import { describe, expect, it } from 'vitest';
import { FAULTS, runWithFaults, type Exception, type Fault, type Plan } from './fault-model.js';
import { TELLING } from './test-support.js';

const METHODS = [
  'claimNext',
  'findOwner',
  'beat',
  'finish',
  'listRunning',
  'failAbandoned',
] as const;
type Tested = (typeof METHODS)[number] | 'tryToSave' | (typeof TELLING)[number];

interface Tried {
  readonly broken: string[];
  /** The methods at which the fault really happened. */
  readonly methods: Set<string>;
  readonly exceptions: Set<Exception>;
}

/** Tries each fault at the first calls of each method. */
async function tryAll(
  what: Fault['what'],
  planFor: (fault: Fault) => Plan,
  of: readonly Tested[] = METHODS,
): Promise<Tried> {
  const tried: Tried = { broken: [], methods: new Set(), exceptions: new Set() };
  for (const method of of) {
    for (let call = 1; call <= 10; call += 1) {
      const result = await runWithFaults(planFor({ what, method, call }));
      if (!result.reached) break;
      tried.methods.add(method);
      tried.broken.push(...result.broken.map((rule) => `${method} ${String(call)}: ${rule}`));
      for (const exception of result.exceptions) tried.exceptions.add(exception);
    }
  }
  return tried;
}

const LOST = 'confirmed, then lost with the last start';
const LOST_AND_AGAIN = 'confirmed, then lost with the last start, and the app started again';
const TWICE = 'a job ran twice';
const OVERLAP = 'two calls for one person overlapped';
const LAST_CALL = 'a call right after the loss';

type Expected = Partial<Record<Fault['what'], Exception[]>>;

/**
 * Every order in which one call to the database can go wrong. `runWithFaults` says what is checked:
 * no job runs twice, no two calls of upstream for one person at once, none by a process that lost the
 * job, everything ends, and the queue works afterwards.
 *
 * Decision 0008 describes the exceptions. Each test names those that really happen in it, so that no
 * other one can come in, and none is allowed that does not exist.
 */
describe('[isolation-rule-4] a database call that is', { timeout: 60_000 }, () => {
  const withoutCrash = METHODS.filter((method) => method !== 'failAbandoned');

  // One app knows what it has started. Only an app that is started again does not.
  it.each(FAULTS)('%s: one app', async (what) => {
    const { broken, methods, exceptions } = await tryAll(what, (fault) => ({
      apps: 1,
      faults: [fault],
    }));
    expect(broken).toEqual([]);
    expect([...methods]).toEqual(withoutCrash);
    const expected: Expected = { [LOST]: [LAST_CALL], [LOST_AND_AGAIN]: [LAST_CALL, TWICE] };
    expect([...exceptions].sort()).toEqual(expected[what] ?? []);
  });

  it.each(FAULTS)('%s: two apps on one database', async (what) => {
    const { broken, methods, exceptions } = await tryAll(what, (fault) => ({
      apps: 2,
      faults: [fault],
    }));
    expect(broken).toEqual([]);
    expect([...methods]).toEqual(withoutCrash);
    const expected: Expected = {
      'saved, frozen for 5 minutes': [OVERLAP],
      [LOST]: [LAST_CALL, TWICE, OVERLAP],
      [LOST_AND_AGAIN]: [LAST_CALL, TWICE, OVERLAP],
    };
    expect([...exceptions].sort()).toEqual(expected[what] ?? []);
  });

  // Only after such a claim the app tries whether the database saves changes.
  it.each(FAULTS.flatMap((what) => ([1, 2] as const).map((apps) => [what, apps] as const)))(
    '%s: after a claim that was answered late, with %d app(s) on one database',
    async (what, apps) => {
      const tried = await tryAll(
        what,
        (fault) => ({
          apps,
          faults: [{ what: 'saved, answered after a minute', method: 'claimNext', call: 1 }],
          alsoInFirst: fault,
        }),
        ['tryToSave'],
      );
      expect([...new Set(tried.broken)]).toEqual([]);
      expect([...tried.methods]).toEqual(['tryToSave']);
      const expected: Expected =
        apps === 1 ? {} : { [LOST]: [TWICE, OVERLAP], [LOST_AND_AGAIN]: [TWICE, OVERLAP] };
      expect([...tried.exceptions].sort()).toEqual(expected[what] ?? []);
    },
  );

  /** `runWithFaults` checks after each of these runs that people were told of what failed, and rightly. */
  it.each(FAULTS.flatMap((what) => ([1, 2] as const).map((apps) => [what, apps] as const)))(
    '[job-cycle] %s: while people are told of a failed job, with %d app(s) on one database',
    async (what, apps) => {
      const tried = await tryAll(
        what,
        (fault) => ({ apps, faults: [fault], firstFails: true }),
        TELLING,
      );
      expect([...new Set(tried.broken)]).toEqual([]);
      expect([...tried.methods]).toEqual([...TELLING]);
    },
  );

  it.each(FAULTS)('%s: in the app that comes after a crash', async (what) => {
    const crash = { what: 'crash before', method: 'beat', call: 4 } as const;
    const { broken, methods, exceptions } = await tryAll(what, (fault) => ({
      apps: 1,
      faults: [crash, fault],
    }));
    expect(broken).toEqual([]);
    expect([...methods]).toEqual([...METHODS]);
    const expected: Expected = {
      [LOST]: [LAST_CALL, TWICE],
      [LOST_AND_AGAIN]: [LAST_CALL, TWICE],
    };
    expect([...exceptions].sort()).toEqual(expected[what] ?? []);
  });
});
