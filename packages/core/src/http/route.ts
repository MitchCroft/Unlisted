import type { PersonRight } from '../ports/access-repository.js';
import type { Meant, Shape } from './shape.js';

/**
 * Who may call a route, in the words of the server's access check (docs/design.md, isolation rule 2).
 */
export type WhoMayCall =
  'public' | 'own-session' | 'signed-in' | 'admin' | { readonly person: PersonRight };

/** Times cross as text, such as `2026-12-31T09:30:00.000Z`. */
export type IsoTime = string;

interface RouteParts {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** With a name such as `:personId` for each part that the caller fills in. */
  readonly url: string;
  readonly access: WhoMayCall;
  /**
   * Only for the owner of the person, until helpers can get a permission for it (#356). The access check
   * does not read this: the part behind the route refuses others with `only-the-owner`.
   */
  readonly ownerOnly?: true;
  readonly body?: Shape<unknown>;
  /** The body names up to 2,000 letters, which is more than the server takes elsewhere. */
  readonly takesLongLists?: true;
  /** The body has a text as long as a whole mail, which is more than the server takes elsewhere. */
  readonly takesLongText?: true;
  /** Everything in an address is text, so a query has no numbers and no yes or no. */
  readonly query?: Shape<Readonly<Record<string, string | undefined>>>;
}

declare const answers: unique symbol;
/** One thing that the screens can ask the server. */
export interface Route<Answer = unknown> extends RouteParts {
  /** Only for the compiler. Nothing has it. */
  readonly [answers]?: Answer;
}

/** `route<Answer>()({ ... })`: twice, because the compiler finds out the rest only when nothing is given. */
export const route =
  <Answer>() =>
  <const Parts extends RouteParts>(parts: Parts): Parts & Route<Answer> =>
    parts;

/** What a route answers with. Undefined when there is nothing to say: 204, without a body. */
export type AnswerOf<R> = R extends Route<infer Answer> ? Answer : never;

type NamesIn<Url extends string> = Url extends `${string}:${infer Rest}`
  ? Rest extends `${infer Name}/${infer More}`
    ? Name | NamesIn<More>
    : Rest
  : never;

type Needs<Name extends string, T> = [T] extends [never] ? unknown : Readonly<Record<Name, T>>;

/** What a caller has to give along: only what the route has. */
export type Asks<R extends RouteParts> = Needs<
  'params',
  [NamesIn<R['url']>] extends [never] ? never : Readonly<Record<NamesIn<R['url']>, string>>
> &
  (R extends { readonly body: infer B } ? { readonly body: Meant<B> } : unknown) &
  (R extends { readonly query: infer Q } ? { readonly query?: Meant<Q> } : unknown);
