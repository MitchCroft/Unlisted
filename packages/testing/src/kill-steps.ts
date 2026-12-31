/**
 * Lets a test end its app at any step of its work, as a killed process ends: nothing that it called after
 * that is done, and nothing more happens in it. Each call of an object from `around` is two steps, one right
 * before it and one right after it.
 */
export class KillSteps {
  /** Every step that was taken, such as `before sendings.begin`. */
  readonly taken: string[] = [];
  /** Settles at the step where it ends. */
  readonly killed: Promise<'killed'>;
  private kill: () => void = () => undefined;

  /** Ends at the step with this number, counted from 0. Left out, it goes on to the end. */
  constructor(private readonly killAt = Infinity) {
    this.killed = new Promise((resolve) => {
      this.kill = () => {
        resolve('killed');
      };
    });
  }

  /** The same object, with steps round every method. All of them have to be asynchronous. */
  around<Target extends object>(name: string, target: Target): Target {
    return stepsAround(name, target, (step) => this.step(step));
  }

  private async step(name: string): Promise<void> {
    if (this.taken.length >= this.killAt) {
      this.kill();
      await new Promise<never>(() => undefined);
    }
    this.taken.push(name);
  }
}

/** Calls `step` right before and right after each call of a method, and waits for it. */
export const stepsAround = <Target extends object>(
  name: string,
  target: Target,
  step: (name: string) => Promise<void>,
): Target =>
  new Proxy(target, {
    get: (its, key): unknown => {
      const method: unknown = Reflect.get(its, key, its);
      if (typeof method !== 'function') return method;
      const what = `${name}.${String(key)}`;
      return async (...given: unknown[]): Promise<unknown> => {
        await step(`before ${what}`);
        const result: unknown = await Reflect.apply(method, its, given);
        await step(`after ${what}`);
        return result;
      };
    },
  });
