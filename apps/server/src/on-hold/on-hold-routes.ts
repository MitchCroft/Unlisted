import {
  ROUTES,
  asPersonId,
  type ErrorAnswer,
  type Meant,
  type OnHoldListAnswer,
  type PeopleOnHold,
  type PersonOnHold,
  type Route,
  type UseResult,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';

/** The address, who may call it and what goes in, from the one list that the pages of the app use as well. */
const optionsOf = ({ method, url, access, body }: Route) => ({
  method,
  url,
  config: { access },
  ...(body === undefined ? {} : { schema: { body: body.schema } }),
});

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

const answer = (
  statusCode: number,
  error: string,
  message: string,
  reason?: 'changed-since' | 'work-not-over' | 'folder-unreadable',
): ErrorAnswer => {
  const said = { statusCode, error, message };
  return reason === undefined ? said : { ...said, reason, details: {} };
};

const ONLY_ADMINS = answer(403, 'Forbidden', 'Only an admin may do this');
const SAY_WHICH = answer(
  400,
  'Bad Request',
  'Say what was on the page, or that this person begins from nothing',
);
const CHANGED = answer(
  409,
  'Conflict',
  'The folder is not as it was on the page, so nothing was done. Look at it again',
  'changed-since',
);
const NOT_OVER = answer(
  409,
  'Conflict',
  'The last work for this person is not over yet. Try again in a few minutes',
  'work-not-over',
);
const UNREADABLE: ErrorAnswer = {
  ...answer(
    409,
    'Conflict',
    'Nothing in this folder can be used. Put a copy back first',
    'folder-unreadable',
  ),
  problemCode: 'RECORD-02',
};

const WHY_NOT: Readonly<Record<Extract<UseResult, { ok: false }>['reason'], ErrorAnswer>> = {
  'only-admins': ONLY_ADMINS,
  no_such_person: answer(404, 'Not Found', 'This person is not there'),
  'jobs-left': NOT_OVER,
  busy: NOT_OVER,
  'cannot-read': UNREADABLE,
  gone: answer(404, 'Not Found', 'This person is not there'),
  // Each of these means that the page is out of date.
  'changed-since': CHANGED,
  'not-stopped': CHANGED,
  lost: CHANGED,
  older: CHANGED,
};

const refuse = (reply: FastifyReply, why: ErrorAnswer): FastifyReply =>
  reply.code(why.statusCode).send(why);
