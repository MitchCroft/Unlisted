import type { RequestSummary } from './request.js';

/**
 * Why the removal tool writes nothing more to a company.
 *
 * - `left-out`: somebody skipped it. What waits for it all the same still goes: an answer, and a letter that
 *   goes again. No form asks for the person any more, and no reminder comes.
 * - `off-the-list`: the tool took it off its list of companies. Nothing goes to it.
 * - `not-covered`: the tool has no checked way to reach it for this place, or for the address that it gave.
 *   Nothing goes to it. Only the tool itself can tell which those are (`ListNotCovered`).
 */
export type NoLongerHandled = 'left-out' | 'off-the-list' | 'not-covered';

/** The one that counts when there is more than one: after it, the least goes. */
export const whyNoLongerHandled = ({
  noLongerHandled,
  notCovered,
}: Pick<RequestSummary, 'noLongerHandled' | 'notCovered'>): NoLongerHandled | undefined =>
  notCovered === true ? 'not-covered' : noLongerHandled;

/** The states of a request that asks somebody to fill in a form, besides a first letter that is one. */
const FORM_STATES: readonly string[] = ['form', 'form_blocked', 'form_followup'];
/** The states in which the company has settled nothing, and has the letter. */
const WAITS_FOR_THEM: readonly string[] = ['sent', 'acknowledged', 'answered'];
export const hasTheLetter = (state: string): boolean => WAITS_FOR_THEM.includes(state);

/**
 * Why the tool does nothing more about a request, although it has no result: it never sends what is written for
 * it, or has left its form out. So nobody has to do anything, but they can still complain. Undefined where the request goes on, or the company settled it.
 */
export function whyNothingToDo(
  request: Pick<RequestSummary, 'state' | 'via' | 'answer'>,
  why: NoLongerHandled | undefined,
): NoLongerHandled | undefined {
  const { answer, state, via } = request;
  const isForm = FORM_STATES.includes(state) || (state === 'draft' && via === 'form');
  const isOver = {
    // An answer goes all the same.
    'left-out': isForm && answer !== 'queued',
    'off-the-list': isForm || state === 'draft',
    'not-covered': isForm || state === 'draft' || hasTheLetter(state),
  };
  return why !== undefined && isOver[why] ? why : undefined;
}
