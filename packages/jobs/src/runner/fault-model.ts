import type { JobHandler, JobId, PersonId } from '@unlisted/core';
import { World, ann, ben, type AppProcess, type Method } from './test-support.js';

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
  'saved, frozen for 5 minutes',
  'confirmed, then lost by the database',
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
}

export interface Result {
  /** Whether every fault of the plan really happened. */
  readonly reached: boolean;
  /** Every rule that was broken. */
  readonly broken: readonly string[];
}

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
export async function runWithFaults({ apps, faults }: Plan): Promise<Result> {
  const world = new World();
  const broken: string[] = [];
  const reached = new Set<number>();
  const given: JobId[] = [];
  const calls = new Map<JobId, number>();
  const going = new Set<{ readonly app: AppProcess; readonly person: PersonId }>();
  const has = (what: Fault['what']): boolean => faults.some((fault) => fault?.what === what);
  // What nothing in the app can prevent, as decision 0008 says. Each needs two apps.
  const mayOverlap = has('saved, frozen for 5 minutes') && apps === 2;
  const mayRepeat = has('confirmed, then lost by the database');

  const handlerOf = (app: AppProcess): JobHandler => ({
    run: async ({ id, personId }, hold) => {
      given.push(id);
      for (let call = 0; call < CALLS_PER_JOB; call += 1) {
        if (!(await hold.confirm())) return { outcome: 'failed' };
        const running = await world.repository.listRunning();
        if (!running.some((job) => job.id === id && job.mark.startsWith(`mark-${app.name}-`))) {
          broken.push(`${id} calls upstream although ${app.name} does not have it any more`);
        }
        if ([...going].some((other) => other.person === personId && other.app.isAlive())) {
          if (!mayOverlap) broken.push(`${id} calls upstream beside another call for that person`);
        }
        const entry = { app, person: personId };
        going.add(entry);
        await new Promise<void>((resolve) => {
          app.timers.after(CALL_TAKES, resolve);
          hold.stop.addEventListener('abort', () => app.timers.after(CALL_ENDS_WITHIN, resolve));
        });
        going.delete(entry);
        calls.set(id, (calls.get(id) ?? 0) + 1);
      }
      return { outcome: 'done' };
    },
  });

  let started = 0;
  const startApp = (): void => {
    const number = started;
    const fault = faults[number];
    started += 1;
    let count = 0;
    world.startApp({
      handlersOf: (app) => ({ prepare: handlerOf(app) }),
      prepare: (app) => {
        const crash = (): Promise<never> => {
          app.crash();
          world.timers.after(10 * SECOND, startApp);
          return new Promise(() => undefined);
        };
        app.interference = async (method, call) => {
          if (method === fault?.method) count += 1;
          const late = world.timers.now() > FAULTS_UNTIL;
          if (method !== fault?.method || count !== fault.call || late) return call();
          reached.add(number);
          switch (fault.what) {
            case 'refused':
              throw new Error('refused');
            case 'never answered':
              return new Promise(() => undefined);
            case 'crash before':
              return crash();
            default:
          }
          const bringBack = world.repository.remember();
          const answer = await call();
          switch (fault.what) {
            case 'saved, answer lost':
              throw new Error('connection lost');
            case 'saved, never answered':
              return new Promise(() => undefined);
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
              return answer;
          }
        };
      },
    });
  };

  await world.queue('job-1', ann);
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
    if (runs > 1 && !(mayRepeat && apps === 2)) broken.push(`${id} ran ${String(runs)} times`);
    if (state === 'done' && calls.get(id as JobId) !== CALLS_PER_JOB * runs) {
      broken.push(`${id} counts as done and did not do everything`);
    }
  }
  await world.queue('job-8', ann);
  await world.queue('job-9', ben);
  await world.pass(3 * MINUTE);
  for (const id of ['job-8', 'job-9']) {
    const state = await world.state(id);
    if (state !== 'done') broken.push(`afterwards ${id} is ${String(state)}`);
  }
  return { reached: faults.every((fault, i) => fault === undefined || reached.has(i)), broken };
}
