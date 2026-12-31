import { route } from './route.js';
import { object, text } from './shape.js';
import {
  DOOR_ADDRESS,
  FIRST_ADMIN_ADDRESS,
  LONGEST_SETUP_CODE,
  SESSION_ADDRESS,
  type Door,
  type WhoIsSignedIn,
} from './signing-in.js';

const email = text(254);
const password = text(256);

/** What is said there is in `signing-in.ts`. */
export const sessionRoutes = {
  door: route<Door>()({ method: 'GET', url: DOOR_ADDRESS, access: 'public' }),
  /** 401 when nobody is. */
  whoIsSignedIn: route<WhoIsSignedIn>()({
    method: 'GET',
    url: SESSION_ADDRESS,
    access: 'signed-in',
  }),
  signIn: route<WhoIsSignedIn>()({
    method: 'POST',
    url: SESSION_ADDRESS,
    access: 'public',
    body: object({ email, password }),
  }),
  signOut: route<undefined>()({ method: 'DELETE', url: SESSION_ADDRESS, access: 'signed-in' }),
  /** Signs nobody in: the page does that next, with the same words. */
  makeFirstAdmin: route<undefined>()({
    method: 'POST',
    url: FIRST_ADMIN_ADDRESS,
    access: 'public',
    body: object({ code: text(LONGEST_SETUP_CODE), displayName: text(200), email, password }),
  }),
} as const;
