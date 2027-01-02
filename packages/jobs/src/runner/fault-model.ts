import type { JobHandler, JobId, PersonId } from '@unlisted/core';
import { TELLING, World, ann, ben, type AppProcess, type Method } from './test-support.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** What can go wrong with one call to the database. */
export const FAULTS = [
  'refused',
  'saved, answer lost',
  'never answered',
  'saved, never answered',
  'crash before',
  'saved, crash after',
  'saved, answered after a minute',
  'saved after a minute',
  'saved, frozen for 5 minutes',
  'confirmed, then lost by the database',
  'confirmed, then lost with the last start',
  'confirmed, then lost with the last start, and the app started again',
] as const;

export interface Fault {
  readonly what: (typeof FAULTS)[number];
  readonly method: Method;
  /** The fault happens at this call of the method, counted from 1. */
  readonly call: number;
}

export interface Plan {
  /** With two, the second one starts a moment after the first and can take over from it. */
  readonly apps: 1 | 2;
  /** Faults of the app that starts first, second and so on. After a crash another app starts. */
  readonly faults: readonly (Fault | undefined)[];
  /** One more, in the app that starts first. */
  readonly alsoInFirst?: Fault;
  /** The handler of the first job says that it failed. */
  readonly firstFails?: boolean;
}

export interface Result {
  /** Whether every fault of the plan really happened. */
  readonly reached: boolean;
  /** Every rule that was broken. */
  readonly broken: readonly string[];
  /** What happened although it should not, where nothing in the app can prevent it. */
  readonly exceptions: ReadonlySet<Exception>;
}

export type Exception =
  | 'a job ran twice'
  | 'two calls for one person overlapped'
  /** The database lost the start between its yes and the call. */
  | 'a call right after the loss';

const CALLS_PER_JOB = 3;
const CALL_TAKES = 20 * SECOND;
/** Later than this no fault happens, so that the queue has time to recover before it is checked. */
const FAULTS_UNTIL = 5 * MINUTE;
/** How long upstream needs to end after it was told to stop. */
const CALL_ENDS_WITHIN = 5 * SECOND;

/**
 * Runs three jobs of two people, each with three calls of upstream, while the planned faults happen.
 * The handler does what `JobHold` asks for: it makes a call only after a yes from `confirm`. Says
 * which rules were broken on the way, and whether the queue still works afterwards.
 */
export async function runWithFaults({
  apps,
  faults,
  alsoInFirst,
  firstFails = false,
}: Plan): Promise<Result> {
  const world = new World();
  const broken: string[] = [];
  const reached = new Set<Fault>();
  const given: JobId[] = [];
  /** Jobs of which one run got to its end. */
  const complete = new Set<JobId>();
  const going = new Set<{ readonly app: AppProcess; readonly person: PersonId }>();
  const exceptions = new Set<Exception>();
  /** Undoes the last start of a job, and everything since. A failover loses more than one change. */
  let undoLastStart: (() => void) | undefined;
  let lostAt: number | undefined;

  // What nothing in the app can prevent, as decision 0008 says. An app knows what it has started, but
  // not what another one has, or it did itself before it was started again.
  const planned = [...faults, alsoInFirst];
  const has = (...any: Fault['what'][]): boolean =>
    planned.some((fault) => fault !== undefined && any.includes(fault.what));
  const losesStart = has(
    'confirmed, then lost with the last start',
    'confirmed, then lost with the last start, and the app started again',
  );
  const startedAgain = has(
    'crash before',
    'saved, crash after',
    'confirmed, then lost with the last start, and the app started again',
  );
  const losesChanges = losesStart || has('confirmed, then lost by the database');
  // Two apps can find it at the same moment, and an app cannot know what was saved without an answer. The
  // database makes one message of them.
  const mayBeToldAgain =
    apps === 2 || planned.some((fault) => fault !== undefined && TELLING.includes(fault.method));
  const mayRunTwice = losesStart && (apps === 2 || startedAgain);
  const mayOverlap = apps === 2 && (losesStart || has('saved, frozen for 5 minutes'));

  const handlerOf = (app: AppProcess): JobHandler => ({
    run: async ({ id, personId }, hold) => {
      given.push(id);
      for (let call = 0; call < CALLS_PER_JOB; call += 1) {
        if (!(await hold.confirm())) return { outcome: 'failed' };
        const running = await world.repository.listRunning();
        const isOurs = running.some(
          (job) => job.id === id && job.mark.startsWith(`mark-${app.name}-`),
        );
        if (!isOurs) {
          if (lostAt === world.timers.now()) exceptions.add('a call right after the loss');
          else broken.push(`${id} calls upstream although ${app.name} does not have it any more`);
        }
        if ([...going].some((other) => other.person === personId && other.app.isAlive())) {
          if (mayOverlap) exceptions.add('two calls for one person overlapped');
          else broken.push(`${id} calls upstream beside another call for that person`);
        }
        const entry = { app, person: personId };
        going.add(entry);
        await new Promise<void>((resolve) => {
          app.timers.after(CALL_TAKES, resolve);
          hold.stop.addEventListener('abort', () => app.timers.after(CALL_ENDS_WITHIN, resolve));
        });
        going.delete(entry);
      }
      if (firstFails && id === 'job-1') return { outcome: 'failed', failure: 'upstream' };
      complete.add(id);
      return { outcome: 'done' };
    },
  });

  let started = 0;
  const startApp = (): void => {
    const number = started;
    const own = [faults[number], number === 0 ? alsoInFirst : undefined];
    started += 1;
    const counts = new Map<Method, number>();
    world.startApp({
      handlersOf: (app) => ({ prepare: handlerOf(app) }),
      prepare: (app) => {
        const crash = (): Promise<never> => {
          app.crash();
          world.timers.after(10 * SECOND, startApp);
          return new Promise(() => undefined);
        };
        const wait = (milliseconds: number): Promise<void> =>
          new Promise((resolve) => world.timers.after(milliseconds, resolve));
        app.interference = async (method, send) => {
          const call: typeof send = async () => {
            const undo = method === 'claimNext' ? world.repository.remember() : undefined;
            const answer = await send();
            if (undo !== undefined && answer !== undefined) undoLastStart = undo;
            return answer;
          };
          const count = (counts.get(method) ?? 0) + 1;
          counts.set(method, count);
          const fault = own.find((one) => one?.method === method && one.call === count);
          if (fault === undefined || world.timers.now() > FAULTS_UNTIL) return call();
          reached.add(fault);
          switch (fault.what) {
            case 'refused':
              throw new Error('refused');
            case 'never answered':
              return new Promise(() => undefined);
            case 'crash before':
              return crash();
            case 'saved after a minute':
              await wait(MINUTE);
              return call();
            default:
          }
          const bringBack = world.repository.remember();
          const answer = await call();
          switch (fault.what) {
            case 'saved, answer lost':
              throw new Error('connection lost');
            case 'saved, never answered':
              return new Promise(() => undefined);
            case 'saved, answered after a minute':
              await wait(MINUTE);
              return answer;
            case 'saved, crash after':
              return crash();
            case 'saved, frozen for 5 minutes':
              app.freeze();
              world.timers.after(5 * MINUTE, () => {
                app.thaw();
              });
              return answer;
            case 'confirmed, then lost by the database':
              bringBack();
              lostAt = world.timers.now();
              return answer;
            case 'confirmed, then lost with the last start':
              (undoLastStart ?? bringBack)();
              lostAt = world.timers.now();
              return answer;
            case 'confirmed, then lost with the last start, and the app started again':
              (undoLastStart ?? bringBack)();
              lostAt = world.timers.now();
              world.timers.after(SECOND, () => {
                app.crash();
                world.timers.after(SECOND, startApp);
              });
              return answer;
          }
        };
        // Such a call is cut off in the end, as Postgres does after 60 seconds. The queue goes on without that.
        app.whenTelling = (method, send) =>
          Promise.race([
            app.interference(method, send),
            wait(MINUTE).then(() => Promise.reject(new Error('cut off'))),
          ]);
      },
    });
  };

  // One of the daily round asks one question more before people are told.
  await world.queue('job-1', ann, firstFails ? { origin: 'schedule' } : {});
  await world.queue('job-2', ann);
  await world.queue('job-3', ben);
  startApp();
  await world.pass(SECOND);
  if (apps === 2) startApp();
  await world.pass(15 * MINUTE);

  for (const id of ['job-1', 'job-2', 'job-3']) {
    const state = await world.state(id);
    if (state !== 'done' && state !== 'failed') broken.push(`${id} is still ${String(state)}`);
    const runs = given.filter((one) => one === id).length;
    if (runs > 1) {
      if (mayRunTwice) exceptions.add('a job ran twice');
      else broken.push(`${id} ran ${String(runs)} times`);
    }
    if (state === 'done' && !complete.has(id as JobId)) {
      broken.push(`${id} counts as done and did not do everything`);
    }
  }
  for (const id of ['job-1', 'job-2', 'job-3']) {
    const { saved, raised } = await world.reasons(id);
    const isFailed = (await world.state(id)) === 'failed';
    if (isFailed !== (saved !== undefined)) broken.push(`${id} has the reason ${String(saved)}`);
    if (isFailed && raised.length === 0) broken.push(`nobody was told of ${id}`);
    // Whatever such a database forgot was true for a while, and may have been told.
    if (losesChanges) continue;
    if (raised.some((reason) => reason !== saved))
      broken.push(`${id} was told with another reason`);
    if (raised.length > 1 && !mayBeToldAgain) broken.push(`${id} was told more than once`);
    // This says to people that nothing was sent.
    if (saved === 'not-started' && given.includes(id as JobId)) {
      broken.push(`${id} ran and counts as never started`);
    }
  }
  await world.queue('job-8', ann);
  await world.queue('job-9', ben);
  await world.pass(3 * MINUTE);
  for (const id of ['job-8', 'job-9']) {
    const state = await world.state(id);
    if (state !== 'done') broken.push(`afterwards ${id} is ${String(state)}`);
  }
  return {
    reached: planned.every((fault) => fault === undefined || reached.has(fault)),
    broken,
    exceptions,
  };
}
