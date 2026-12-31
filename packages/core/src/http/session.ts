import type { AccountRole } from '../ports/access-repository.js';
import { route } from './route.js';
import { object, text } from './shape.js';

/**
 * Shows that a request comes from a page of the app. The answers that say who is signed in have a value in
 * this header, and each request that changes something brings it back in the same one. It is in no answer
 * itself, so that no screen gets to see it.
 */
export const PAGE_HEADER = 'x-csrf-token';

/** Times cross as text, such as `2026-12-31T09:30:00.000Z`. */
export type IsoTime = string;

/** Who is signed in in this browser. */
export type WhoIsSignedIn =
  | { readonly signedIn: true; readonly displayName: string; readonly role: AccountRole }
  | {
      readonly signedIn: false;
      /** The first admin still has to be made, so that page comes before the one to sign in. */
      readonly needsSetup: boolean;
    };

const email = text(1000);
const password = text(1000);

/** Built in #74, whose own file has the same addresses and answers. */
export const sessionRoutes = {
  whoIsSignedIn: route<WhoIsSignedIn>()({ method: 'GET', url: '/api/session', access: 'public' }),
  /** 401 for a wrong address or password, without saying which. */
  signIn: route<WhoIsSignedIn>()({
    method: 'POST',
    url: '/api/session',
    access: 'public',
    body: object({ email, password }),
  }),
  signOut: route<undefined>()({ method: 'DELETE', url: '/api/session', access: 'signed-in' }),
  /** Only while there is no account. The code is in the log. */
  makeFirstAdmin: route<WhoIsSignedIn>()({
    method: 'POST',
    url: '/api/setup',
    access: 'public',
    body: object({ code: text(1000), displayName: text(1000), email, password }),
  }),
} as const;
