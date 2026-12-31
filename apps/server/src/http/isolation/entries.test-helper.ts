import type { Entries } from './check-route.test-helper.js';

/**
 * Every route of the server, with who may use it and a request that works. The matrix sends that request as
 * everybody who can be different for an access check. A route that is missing here fails the tests.
 *
 * How to add one is in docs/architecture/testing.md, "A new route".
 */
export const ENTRIES: Entries = {
  'GET /healthz': { who: 'anyone' },

  'GET /api/admin/on-hold': {
    who: 'admin',
    adminSeesNames: 'An admin has to know in whose folder a copy is missing',
  },
  'POST /api/admin/on-hold/:held/use': {
    who: 'admin',
    body: { fromNothing: true },
    // Everybody has a job that waits. The tests of the route have the rest.
    answer: { statusCode: 409, reason: 'work-not-over' },
  },

  'GET /api/door': { who: 'anyone' },
  'POST /api/first-admin': {
    who: 'anyone',
    body: {
      code: 'made-up',
      displayName: 'Zoe Example',
      email: 'zoe@example.org',
      password: 'a long enough password',
    },
    // There is an admin already.
    answer: { statusCode: 409, reason: 'nothing-to-set-up' },
  },
  'POST /api/session': {
    who: 'anyone',
    // It signs nobody in, so that it stays the same for everybody. The tests of the sign-in have the rest.
    body: { email: 'nobody@example.org', password: 'made-up' },
    answer: { statusCode: 401, reason: 'wrong-login' },
  },
  'GET /api/session': { who: 'each-their-own' },
  'DELETE /api/session': { who: 'signed-in' },
};
