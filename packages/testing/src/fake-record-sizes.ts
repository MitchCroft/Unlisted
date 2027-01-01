import type { PersonId, RecordSizes } from '@unlisted/core';

/** The sizes of records without any files. The limit is that of the real one in packages/upstream-adapter. */
export class FakeRecordSizes implements RecordSizes {
  readonly limitBytes = 32 * 1024 * 1024;
  private readonly sizes = new Map<PersonId, number>();
  private always: Error | undefined;
  private once: Error | undefined;

  set(personId: PersonId, bytes: number): this {
    this.sizes.set(personId, bytes);
    return this;
  }

  /** Every look fails from now on, until it gets undefined. */
  fail(error: Error | undefined): void {
    this.always = error;
  }

  failOnce(error: Error): void {
    this.once = error;
  }

  sizeOf(personId: PersonId): Promise<number | undefined> {
    const error = this.once ?? this.always;
    this.once = undefined;
    return error === undefined ? Promise.resolve(this.sizes.get(personId)) : Promise.reject(error);
  }
}
