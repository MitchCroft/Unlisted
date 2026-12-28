import type { IdGenerator } from '@unlisted/core';

/** Predictable ids: id-1, id-2, and so on. */
export class SequentialIdGenerator implements IdGenerator {
  private counter = 0;

  newId(): string {
    this.counter += 1;
    return `id-${String(this.counter)}`;
  }
}
