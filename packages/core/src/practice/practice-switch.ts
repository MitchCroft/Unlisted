import { checkAuditEntry } from '../audit/audit-entry.js';
import type { AuditAction, AuditEntry, NewAuditEntry } from '../audit/audit-entry.js';

declare const brand: unique symbol;
/** A random id for each time that practice mode is switched on. The copy of that time has the same one. */
export type PracticeRound = string & { readonly [brand]: 'PracticeRound' };
export const asPracticeRound = (value: string): PracticeRound => value as PracticeRound;

/**
 * What a database says about practice mode (#371). `on` is the real one, while people work on a copy of it.
 * `copy` is that copy, where nothing that anybody does is real.
 */
export type PracticeState =
  | { readonly is: 'off' }
  | { readonly is: 'on' | 'copy'; readonly round: PracticeRound; readonly since: Date };

/** The part that every start needs. It changes nothing. */
export interface PracticeLook {
  /**
   * Never guesses: it fails when the answer is damaged or cannot be read. Whoever asks does nothing then,
   * because a letter could go that was only meant as practice. No error repeats a stored value.
   */
  read(): Promise<PracticeState>;
}

/** The entry for the audit trail that belongs to a switch. */
export type PracticeEntry<
  Action extends 'practice-mode-on' | 'practice-mode-off' =
    'practice-mode-on' | 'practice-mode-off',
> = Extract<NewAuditEntry, { readonly action: Action }>;

/**
 * Switches practice mode in the real database, for every process that uses it. Each call is one step: all of
 * it is saved, or nothing. While it is on, the queue gives no job to anybody (`JobRepository.claimNext`).
 *
 * It makes no copy and removes none. What is around it has to do that, and to start the app again.
 */
export interface PracticeSwitch extends PracticeLook {
  /**
   * Refused with `jobs-open` while any job waits or runs, whoever asked for it, and with `on-already` in a
   * copy too. Ends every session. No job can start between this look and the switch.
   */
  switchOn(
    round: PracticeRound,
    entry: PracticeEntry<'practice-mode-on'>,
  ): Promise<'switched-on' | 'on-already' | 'jobs-open'>;
  /**
   * Undefined, with nothing changed, unless this round is on. Ends every session. Writes down who signed in to
   * the copy and who was refused, each with its own id and time, so an entry that is there already is not
   * added again. Whatever is no such entry of this round (`isPracticeSignIn`) is left out and counted: no entry
   * of a damaged copy may keep anybody from switching it off.
   */
  switchOff(
    round: PracticeRound,
    entry: PracticeEntry<'practice-mode-off'>,
    signIns: readonly AuditEntry[],
  ): Promise<{ readonly leftOut: number } | undefined>;
}

const SIGN_INS: readonly string[] = [
  'login-with-password',
  'login-with-service',
  'login-refused',
  'login-refused-to-account',
] satisfies AuditAction[];

/** The time of a round, both ends included. */
export interface PracticeTime {
  readonly since: Date;
  readonly now: Date;
}

/**
 * Whether this entry of the copy goes over into the real audit trail when practice mode ends. Only sign-ins do,
 * also refused ones, and only as the app writes them, because whoever has the files can change a copy.
 *
 * Only from the time of the round: an entry of the real trail can never be corrected, and Postgres cannot
 * store every time. So nothing counts when `since` is no time.
 */
export function isPracticeSignIn(
  entry: AuditEntry,
  { since, now }: PracticeTime,
): entry is AuditEntry & NewAuditEntry {
  if (!SIGN_INS.includes(entry.action) || entry.personId !== undefined) return false;
  // Whatever its type says. No comparison is true for a time that is none.
  const at: unknown = entry.occurredAt;
  if (!(at instanceof Date && at >= since && at <= now)) return false;
  try {
    checkAuditEntry(entry as AuditEntry & NewAuditEntry);
    return true;
  } catch {
    return false;
  }
}
