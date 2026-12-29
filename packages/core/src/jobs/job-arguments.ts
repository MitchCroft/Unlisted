/**
 * What a job is about. Job records are kept, and must not say who was written to or what a letter
 * says. So there is no free text here: each argument has a name from this list, and a form that a
 * person's name, birth date, phone number or password does not have.
 *
 * Text that a job needs, such as a reply that somebody pasted, has to be stored in a place of its own.
 */
export interface JobArguments {
  /** `prepare`: which brokers to write to. */
  readonly brokers?: 'people-search' | 'all';
  /** `prepare` and `send_approved`: at most this many first letters. */
  readonly atMostLetters?: number;
  /** `prepare`: at most this many new forms. */
  readonly atMostForms?: number;
  /** `send_approved`: a SHA-256 hash, in hexadecimal, of everything that the person was shown. */
  readonly approved?: string;
  /** `act`: what the person decided. */
  readonly action?: 'set-aside' | 'mark-sent' | 'report-form';
  /**
   * `act`: the letters or forms that it is about. Each is upstream's reference of the request, with
   * upstream's name for a follow-up behind it: `req-549c0580` or `req-549c0580:final-notice`.
   */
  readonly letters?: readonly string[];
  /** `act`: what is wrong with a form. */
  readonly problem?: 'demands-id' | 'broken' | 'asks-for-more' | 'try-again';
}

/** An argument that could be personal data. The message names neither the argument nor its value. */
export class JobArgumentError extends Error {
  override readonly name = 'JobArgumentError';

  constructor() {
    super('A job can be given only references, hashes, counts and fixed words, never text');
  }
}

/** There are about a thousand brokers. Far too small for a phone number or a date. */
const LARGEST_COUNT = 10_000;

/**
 * Upstream writes references in this form. Its names for follow-ups are lower-case words, such as
 * `answer-wants_id`. They are checked for their form only, because upstream can get new ones.
 */
const LETTER = /^req-[0-9a-f]{8}(?::[a-z]{1,20}(?:[-_][a-z]{1,20}){0,4})?$/;
const SHA_256 = /^[0-9a-f]{64}$/;

const matches =
  (pattern: RegExp) =>
  (value: unknown): boolean =>
    typeof value === 'string' && pattern.test(value);
const oneOf =
  (...words: readonly string[]) =>
  (value: unknown): boolean =>
    words.some((word) => word === value);
const isCount = (value: unknown): boolean =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= LARGEST_COUNT;

const CHECKS = new Map<string, (value: unknown) => boolean>(
  Object.entries({
    brokers: oneOf('people-search', 'all'),
    atMostLetters: isCount,
    atMostForms: isCount,
    approved: matches(SHA_256),
    action: oneOf('set-aside', 'mark-sent', 'report-form'),
    letters: (value) => Array.isArray(value) && value.every(matches(LETTER)),
    problem: oneOf('demands-id', 'broken', 'asks-for-more', 'try-again'),
  } satisfies Record<keyof JobArguments, (value: unknown) => boolean>),
);

/**
 * Throws a `JobArgumentError` for anything that `JobArguments` does not allow. Every `JobRepository`
 * calls it before it saves a job, so no caller can go around it.
 */
export function checkJobArguments(given: JobArguments): void {
  for (const [name, value] of Object.entries(given) as [string, unknown][]) {
    if (value !== undefined && CHECKS.get(name)?.(value) !== true) throw new JobArgumentError();
  }
}
