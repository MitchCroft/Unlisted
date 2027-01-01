import type { LetterId } from '../ports/upstream.js';
import type { KnownRequest } from '../requests/request.js';

/**
 * When something went for the request of this letter before, if this is its first letter all the same. Then it
 * waits to go once more, because the company has another address since. Upstream would send it whatever
 * somebody decides, so it cannot be set aside.
 */
export const wentBeforeAt = (
  { followUp, ref }: LetterId,
  requests: readonly Pick<KnownRequest, 'ref' | 'sentAt'>[],
): Date | undefined =>
  followUp === undefined ? requests.find((request) => request.ref === ref)?.sentAt : undefined;

/** Whether somebody can decide that these do not go. */
export const canBeSetAside = (
  letters: readonly LetterId[],
  requests: readonly Pick<KnownRequest, 'ref' | 'sentAt'>[],
): boolean => letters.every((letter) => wentBeforeAt(letter, requests) === undefined);
