import type { AnswerOf, Asks, ROUTES, RouteName } from '@unlisted/core';
import type { PersonWorld, World } from './world.js';

type Routes = typeof ROUTES;

export interface Asked<Name extends RouteName> {
  readonly world: World;
  readonly asks: Asks<Routes[Name]>;
  /** For a route of a person: the person, who is there. */
  readonly of: PersonWorld;
}

/** An answer for each of these routes. It fails with `Refused` for a no. */
export type Answers<Name extends RouteName> = {
  readonly [N in Name]: (asked: Asked<N>) => AnswerOf<Routes[N]>;
};
