import type { AccountId, PersonId } from '../ids.js';

declare const brand: unique symbol;
/** The app's own id of an audit entry. It is random and says nothing about what happened. */
export type AuditEntryId = string & { readonly [brand]: 'AuditEntryId' };
export const asAuditEntryId = (value: string): AuditEntryId => value as AuditEntryId;

/** What else there is to say about it. See `checkAuditEntry` for what that can be. */
export type AuditDetails = Readonly<Record<string, string | number | boolean>>;

export interface NewAuditEntry {
  readonly id: AuditEntryId;
  /** Whom it is about. Undefined when it is about nobody, such as a login. */
  readonly personId: PersonId | undefined;
  /** Who did it. Undefined when that is not known, such as a login with a name that no account has. */
  readonly accountId: AccountId | undefined;
  /** A fixed word, such as `batch-approved`. */
  readonly action: string;
  readonly details: AuditDetails;
}

/** Who did what, and when the app wrote it down. It never changes. */
export interface AuditEntry extends NewAuditEntry {
  readonly occurredAt: Date;
}

/** An entry that could hold a secret or personal data. The message repeats nothing of it. */
export class AuditEntryError extends Error {
  override readonly name = 'AuditEntryError';

  constructor() {
    super('An audit entry can hold only fixed words, ids, counts and yes or no, never text');
  }
}

/** Such as `login-refused`, `wrong_password` or `req-549c0580`. */
const WORD = /^[a-z]+(?:[-_][a-z0-9]+)*$/;
const RANDOM_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Such as `keptForDays`. */
const DETAIL = /^[a-z][A-Za-z]*$/;
const LONGEST = 64;
/** Too small for a phone number or a date. */
const LARGEST_NUMBER = 100_000;

const isText = (value: unknown, ...forms: readonly RegExp[]): boolean =>
  typeof value === 'string' && value.length <= LONGEST && forms.some((form) => form.test(value));

const isDetail = (value: unknown): boolean =>
  typeof value === 'boolean' ||
  (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= LARGEST_NUMBER) ||
  isText(value, WORD, RANDOM_ID);

/**
 * Throws an `AuditEntryError` for an entry that could hold more than the design allows. An entry cannot be
 * corrected afterwards, and it stays when the person is deleted. So there is no free text in it: only
 * fixed words, ids, counts, and yes or no. A name, an address, a phone number, a day, a sentence and most
 * passwords do not have such a form.
 *
 * The form is all that this can check. A first name in small letters looks like a fixed word, so what
 * writes an entry must still never put there what somebody typed.
 *
 * Every `AuditRepository` calls it before it saves an entry, so no caller can go around it.
 */
export function checkAuditEntry({
  action,
  details,
}: Pick<NewAuditEntry, 'action' | 'details'>): void {
  // Whatever its type says.
  const given: unknown = details;
  const isAllowed =
    isText(action, WORD) &&
    typeof given === 'object' &&
    given !== null &&
    !Array.isArray(given) &&
    Object.entries(given).every(([name, value]) => isText(name, DETAIL) && isDetail(value));
  if (!isAllowed) throw new AuditEntryError();
}
