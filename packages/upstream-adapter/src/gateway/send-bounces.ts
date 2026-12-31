import type { RequestRef } from '@unlisted/core';
import type { Fate } from './send-outcome.js';

/** A letter that the mail server was asked to take, and what became of it. */
export interface Tried {
  readonly ref: RequestRef;
  readonly to: string;
  readonly fate: Fate;
}

/**
 * The bounces whose address may well exist.
 *
 * Upstream takes a refusal of a recipient to mean that the address does not exist, unless the mail server
 * says that it is about the sender or its own rules. Many say neither, only "550". Upstream takes such a
 * letter off its queue for good, and keeps neither the code nor the words of the mail server. So all there is to go by is the order: a
 * missing address stands alone between letters that the mail server takes. Two or more in a row do not,
 * nor does any while it took none at all.
 */
export function doubtfulBounces(tried: readonly Tried[]): readonly Tried[] {
  const runs: Tried[][] = [[]];
  for (const letter of tried) {
    if (letter.fate === 'bounced') runs.at(-1)?.push(letter);
    else runs.push([]);
  }
  const hasTakenNone = runs.length === 1;
  return runs.filter((run) => hasTakenNone || new Set(run.map(({ to }) => to)).size > 1).flat();
}

/**
 * Whether the mail server refused the last two addresses, whatever it took before. That is enough to end
 * a call in the middle. One alone can be missing.
 */
export function hasRefusedTwoInARow(tried: readonly Tried[]): boolean {
  const last = tried.slice(tried.findLastIndex(({ fate }) => fate !== 'bounced') + 1);
  return new Set(last.map(({ to }) => to)).size > 1;
}

/** Whether the next letter would most likely bounce too, and be lost for the same reason. */
export function isRefusingAddresses(tried: readonly Tried[]): boolean {
  const last = tried.at(-1);
  return last !== undefined && doubtfulBounces(tried).includes(last);
}
