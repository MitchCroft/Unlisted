/** Lets what comes for one key wait for each other, in the order in which it came. In this process only. */
export class OneAtATime<Key> {
  /** The end of the newest one, which never fails. */
  private readonly last = new Map<Key, Promise<void>>();

  /** How many keys have something going on. */
  get size(): number {
    return this.last.size;
  }

  async run<T>(key: Key, work: () => Promise<T>): Promise<T> {
    const before = this.last.get(key);
    let end: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => (end = resolve));
    this.last.set(key, ended);
    try {
      await before;
      return await work();
    } finally {
      if (this.last.get(key) === ended) this.last.delete(key);
      end();
    }
  }
}
