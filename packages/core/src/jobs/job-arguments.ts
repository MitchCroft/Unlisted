/**
 * What a job is about. Job records are kept, and must not say who was written to or what a letter
 * says. So there is no free text here: each argument has a name from this list, and a form that a
 * person's name, birth date, phone number or password does not have.
 *
 * Text that a job needs, such as a reply that somebody pasted, has to be stored in a place of its own.
 *
 * Which companies are written to is not here on purpose. `prepare` and `send_approved` ask the person for
 * it when they run (`whatToPrepare`, `chosenCompanies`).
 */
export interface JobArguments {
  /** `prepare`: at most this many first letters. A send with it sends nothing: its limit is of the day. */
  readonly atMostLetters?: number;
  /** `prepare`: at most this many new forms. */
  readonly atMostForms?: number;
  /** `send_approved`: a SHA-256 hash, in hexadecimal, of everything that the person was shown. */
  readonly approved?: string;
  /**
   * `act`: what the person decided. `add-reply` is an answer that they pasted: the text is stored in a place
   * of its own, by the id of the job (`PastedAnswerRepository`). With `letters`, the person said that they
   * sent this one letter themselves, and that is marked first. `decline-details` has the removal tool write its
   * answer to a company that wants an ID or more details, because somebody said so of `reply` (#523).
   */
  readonly action?: 'set-aside' | 'mark-sent' | 'report-form' | 'add-reply' | 'decline-details';
  /**
   * `act`: the letters or forms that it is about. Each is upstream's reference of the request, with
   * upstream's name for a follow-up behind it: `req-549c0580` or `req-549c0580:final-notice`.
   */
  readonly letters?: readonly string[];
  /**
   * `act`: a SHA-256 hash of each of `letters` as the person was shown it, in the same order. Nothing is
   * done with one that says something else when the job runs (`fingerprintOf`, `formFingerprint`).
   */
  readonly shown?: readonly string[];
  /** `act`: what is wrong with a form. */
  readonly problem?: 'demands-id' | 'broken' | 'asks-for-more' | 'try-again';
  /** `act`: the id that the app gave a reply of a company. Nothing else about it is here. */
  readonly reply?: string;
  /** `test_mailbox`: the id that the app gave the mailbox. Nothing else about it is here. */
  readonly mailbox?: string;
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
 * Every follow-up that the pinned upstream writes. A name that it does not have could be a person's.
 * Look at these again when the pinned version changes (docs/research/upstream-findings.md, "Queue
 * labels").
 */
const FOLLOW_UPS: readonly string[] = [
  'answer-form_broken',
  'answer-form_details',
  'answer-partial',
  'answer-refused',
  'answer-use_form',
  'answer-wants_details',
  'answer-wants_id',
  'final-notice',
  'reminder',
];
const REFERENCE = /^req-[0-9a-f]{8}$/;
const APP_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SHA_256 = /^[0-9a-f]{64}$/;

const matches =
  (pattern: RegExp) =>
  (value: unknown): boolean =>
    typeof value === 'string' && pattern.test(value);
const isLetter = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  const [reference = '', ...followUp] = value.split(':');
  return (
    REFERENCE.test(reference) && (followUp.length === 0 || FOLLOW_UPS.includes(followUp.join(':')))
  );
};
const oneOf =
  (...words: readonly string[]) =>
  (value: unknown): boolean =>
    words.some((word) => word === value);
const isCount = (value: unknown): boolean =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= LARGEST_COUNT;

const CHECKS = new Map<string, (value: unknown) => boolean>(
  Object.entries({
    atMostLetters: isCount,
    atMostForms: isCount,
    approved: matches(SHA_256),
    action: oneOf('set-aside', 'mark-sent', 'report-form', 'add-reply', 'decline-details'),
    letters: (value) => Array.isArray(value) && value.every(isLetter),
    shown: (value) => Array.isArray(value) && value.every(matches(SHA_256)),
    problem: oneOf('demands-id', 'broken', 'asks-for-more', 'try-again'),
    reply: matches(APP_ID),
    mailbox: matches(APP_ID),
  } satisfies Record<keyof JobArguments, (value: unknown) => boolean>),
);

/**
 * Throws a `JobArgumentError` for anything that `JobArguments` does not allow. Every `JobRepository`
 * calls it before it saves a job, so no caller can go around it. It is called again before a job
 * starts: a newer version of the app may have saved something that this one does not know, such as a
 * limit, and must not ignore.
 */
export function checkJobArguments(given: JobArguments): void {
  // From a database it can be anything, whatever its type says.
  const value: unknown = given;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new JobArgumentError();
  }
  for (const [name, value] of Object.entries(given) as [string, unknown][]) {
    if (value !== undefined && CHECKS.get(name)?.(value) !== true) throw new JobArgumentError();
  }
}
