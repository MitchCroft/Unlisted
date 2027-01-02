import type { ProblemCode } from '../problems/problems.js';
import { route } from './route.js';
import { object, text } from './shape.js';

/** Something that is not as it should be, with the sentence that its code has in `PROBLEM_CODES`. */
export interface StartProblem {
  readonly code: ProblemCode;
  readonly sentence: string;
  /** More about it and what to do, for the person who runs the app. It has no secret and no path. */
  readonly detail: string;
}

/** One thing that the app has looked at just now. */
export type StartCheckPoint = {
  /**
   * `address` is only whether the page was opened at the address in the settings, and whether signing in is
   * encrypted there. `limits` are those of the jobs, and `tool` is the installed program that writes the letters.
   * `service` is whether the sign-in service answers and is the one in the settings. It is there only when one
   * is set.
   */
  readonly what: 'address' | 'service' | 'data' | 'key' | 'limits' | 'tool';
} & (
  | { readonly state: 'right' }
  /** `weaker`: it works, with less protection than there could be, or not for ever. */
  | { readonly state: 'weaker' | 'wrong'; readonly problem: StartProblem }
  /** The look itself failed or took too long, so nobody knows. */
  | { readonly state: 'not-known'; readonly code: ProblemCode }
);

export interface StartCheckAnswer {
  /** The one in the settings. */
  readonly address: string;
  /** Whether there is a saved mailbox to try the key on. Without one, the app only knows that a key is set. */
  readonly hasMailboxes: boolean;
  /** Each of them once at most. */
  readonly points: readonly StartCheckPoint[];
}

export const startCheckRoutes = {
  /** Looks at everything anew each time. That can take a minute on a slow computer. */
  startCheck: route<StartCheckAnswer>()({
    method: 'GET',
    url: '/api/admin/start-check',
    access: 'admin',
    /** The address in the address bar, without the path. */
    query: object({ openedAt: text(300) }),
  }),
} as const;
