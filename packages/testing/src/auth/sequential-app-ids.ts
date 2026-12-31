import type { IdGenerator } from '@unlisted/core';

/**
 * Predictable ids in the form of the app's own ones, which the audit trail asks for. The last part counts:
 * 000000000001, 000000000002, and so on.
 */
export class SequentialAppIds implements IdGenerator {
  private count = 0;

  newId(): string {
    this.count += 1;
    return `00000000-0000-4000-8000-${String(this.count).padStart(12, '0')}`;
  }
}
