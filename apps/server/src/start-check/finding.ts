import { PROBLEM_CODES, type ProblemCode, type StartProblem } from '@unlisted/core';

/** What a look at one thing has found: a point of the check without its name. */
export type Finding =
  | { readonly state: 'right' }
  | { readonly state: 'weaker' | 'wrong'; readonly problem: StartProblem }
  | { readonly state: 'not-known'; readonly code: ProblemCode };

export const RIGHT: Finding = { state: 'right' };

/** `detail` is for whoever runs the app. It has no secret and no path. */
export const problem = (state: 'weaker' | 'wrong', code: ProblemCode, detail: string): Finding => ({
  state,
  problem: { code, sentence: PROBLEM_CODES[code], detail },
});
