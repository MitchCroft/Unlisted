/**
 * What a job is about, such as the requests that a person approved. References and fingerprints only:
 * job records are kept, and must not say who was written to or what a letter says.
 */
export type JobArguments = Readonly<Record<string, string | number | boolean | readonly string[]>>;

/** An argument that is not a reference. The message names neither the argument nor its value. */
export class JobArgumentError extends Error {
  override readonly name = 'JobArgumentError';

  constructor() {
    super('A job can be given references and fingerprints only, not text, addresses or paths');
  }
}

/** Fits upstream's references, also with a label (`req-549c0580:final-notice`), uuids and hashes. */
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * Refuses anything that cannot be a reference: sentences, names with a space, email addresses, phone
 * numbers with a plus sign, paths. It cannot tell a single word from a reference, so whoever queues a
 * job still has to take care.
 */
export function checkJobArguments(given: JobArguments): void {
  for (const [name, value] of Object.entries<unknown>(given)) {
    const values: readonly unknown[] = Array.isArray(value) ? value : [value];
    if (!NAME.test(name) || !values.every((one) => isReference(one, Array.isArray(value)))) {
      throw new JobArgumentError();
    }
  }
}

function isReference(value: unknown, inList: boolean): boolean {
  if (typeof value === 'string') return REFERENCE.test(value);
  return !inList && (typeof value === 'boolean' || Number.isSafeInteger(value));
}
