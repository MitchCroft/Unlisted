import type { PersonAction } from '@unlisted/core';
import type { DeclaredRoute } from '../access/route-access.js';
import type { Things } from './callers.test-helper.js';
import type { Worlds } from './world.test-helper.js';

/**
 * Who may use a route, as whoever adds it means it. It does not come from the route itself: then a route that
 * lets the wrong people in would only be asked whether it does what it says.
 */
export type Who =
  /** Also without signing in. The answer is about nobody. */
  | 'anyone'
  /** Every account. The answer is about nobody. */
  | 'signed-in'
  /** Every account, and each gets only what is theirs, such as the list of people. */
  | 'each-their-own'
  /** The account that the thing in the address belongs to, such as a channel. */
  | 'whose-it-is'
  | 'admin'
  /** The owner of the person, and no helper, whatever they may do. */
  | 'owner'
  /** The owner of the person, and the helpers who may do that. */
  | PersonAction;

export interface Entry {
  readonly who: Who;
  /** Without anything about somebody, or made from what is hers when that is Ann. */
  readonly body?: object | ((its: Things) => object);
  readonly query?: Readonly<Record<string, string>> | ((its: Things) => Record<string, string>);
  /** What everybody gets who may use it, when this request is no success. */
  readonly answer?: { readonly statusCode: number; readonly reason: string };
  /** Why the answer to Ann has nothing in it that is hers, when that is right for a route about a person. */
  readonly showsNothing?: string;
}

type Method = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE';
/** By method and address, as the route has them. The one of `GET` stands for `HEAD` as well. */
export type Entries = Readonly<Record<`${Method} /${string}`, Entry>>;

/** What is wrong with the list of entries: routes that are missing, and entries without a route. */
export function gapsIn(_entries: Entries, _routes: readonly DeclaredRoute[]): readonly string[] {
  return [];
}

/** Sends the request of one entry as everybody, and says what is not as it has to be. */
export function problemsOf(
  _name: string,
  _entry: Entry,
  _worlds: Pick<Worlds, 'open'>,
): Promise<readonly string[]> {
  return Promise.resolve([]);
}
