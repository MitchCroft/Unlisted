import {
  ROUTES,
  asPersonId,
  type Meant,
  type OnHoldListAnswer,
  type PeopleOnHold,
  type PersonOnHold,
  type UseResult,
} from '@unlisted/core';
import type { FastifyInstance } from 'fastify';
import { optionsOf, refuse, type HttpRefusal } from '../http/shared-route.js';

/** The page "On hold" of the admins. `onHold` has to be the one that uses the check of the jobs. */
export function installOnHoldRoutes(app: FastifyInstance, onHold: PeopleOnHold): void {
  app.route({
    ...optionsOf(ROUTES.peopleOnHold),
    handler: async (request, reply) => {
      const found = request.actor && (await onHold.list(request.actor));
      if (found?.ok !== true) return refuse(reply, ONLY_ADMINS);
      return { people: found.people.map(toAnswer) } satisfies OnHoldListAnswer;
    },
  });

  app.route<{ Params: { held: string }; Body: Meant<typeof ROUTES.useWhatIsThere.body> }>({
    ...optionsOf(ROUTES.useWhatIsThere),
    handler: async (request, reply) => {
      const { actor, params } = request;
      const { fingerprint, fromNothing = false } = request.body;
      if (actor === null) return refuse(reply, ONLY_ADMINS);
      // Otherwise a request that forgot the fingerprint would write to every company again.
      if (fromNothing === (fingerprint !== undefined)) return refuse(reply, SAY_WHICH);
      const result = await onHold.useWhatIsThere(actor, asPersonId(params.held), fingerprint);
      return result.ok ? reply.code(204).send() : refuse(reply, WHY_NOT[result.reason]);
    },
  });
}

/** Field by field, so that nothing new in it is sent without somebody deciding that. */
const toAnswer = (its: PersonOnHold): OnHoldListAnswer['people'][number] => ({
  id: its.id,
  name: its.name,
  why: its.why,
  since: its.since?.toISOString(),
  folder: its.place,
  lastEntryOn: its.lastEntryOn,
  fingerprint: its.fingerprint,
});

const ONLY_ADMINS: HttpRefusal = { statusCode: 403, message: 'Only an admin may do this' };
const NOT_THERE: HttpRefusal = { statusCode: 404, message: 'This person is not there' };
const SAY_WHICH: HttpRefusal = {
  statusCode: 400,
  message: 'Say what was on the page, or that this person begins from nothing',
};
const CHANGED: HttpRefusal = {
  statusCode: 409,
  message: 'The folder is not as it was on the page, so nothing was done. Look at it again',
  reason: 'changed-since',
  details: {},
};
const NOT_OVER: HttpRefusal = {
  statusCode: 409,
  message: 'The last work for this person is not over yet. Try again in a few minutes',
  reason: 'work-not-over',
  details: {},
};
const UNREADABLE: HttpRefusal = {
  statusCode: 409,
  message: 'Nothing in this folder can be used. Put a copy back first',
  reason: 'folder-unreadable',
  details: {},
  problemCode: 'RECORD-02',
};

const WHY_NOT: Readonly<Record<Extract<UseResult, { ok: false }>['reason'], HttpRefusal>> = {
  'only-admins': ONLY_ADMINS,
  no_such_person: NOT_THERE,
  gone: NOT_THERE,
  'jobs-left': NOT_OVER,
  busy: NOT_OVER,
  'cannot-read': UNREADABLE,
  // Each of these means that the page is out of date.
  'changed-since': CHANGED,
  'not-stopped': CHANGED,
  lost: CHANGED,
  older: CHANGED,
  other: CHANGED,
  'at-work': NOT_OVER,
};
