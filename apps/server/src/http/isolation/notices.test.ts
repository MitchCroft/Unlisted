import {
  asAccountId,
  asEventId,
  asJobId,
  asPersonId,
  asReplyId,
  asRequestRef,
  type Actor,
} from '@unlisted/core';
import { createChannelRepository, credentialRepositoryFor } from '@unlisted/db';
import type { FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { RouteAccess } from '../access/route-access.js';
import { ANN, type Things } from './callers.test-helper.js';
import { gapsIn, problemsOf, type Entry } from './check-route.test-helper.js';
import { MATRIX_TIME_LIMIT_MS, makeWorlds, type ForRoutes } from './world.test-helper.js';

/**
 * Shows that the access matrix notices mistakes. The routes here are only in this test, behind the access
 * check of the app. Each is right at first, and then has one mistake.
 */

type Handler = (
  parts: ForRoutes,
  its: Things & { readonly actor: Actor },
  reply: FastifyReply,
  request: FastifyRequest,
) => unknown;

interface Sample {
  readonly entry: Entry;
  readonly access: RouteAccess;
  readonly schema?: RouteOptions['schema'];
  readonly handler: Handler;
}

const notFound = (reply: FastifyReply): FastifyReply =>
  reply.code(404).send({ statusCode: 404, error: 'Not Found', message: 'Not found' });
const notAllowed = (reply: FastifyReply): FastifyReply =>
  reply.code(403).send({ statusCode: 403, error: 'Forbidden', message: 'You may not do this' });

const PEOPLE = '/api/sample/people';
const ONE = `${PEOPLE}/:personId`;
const text = { type: 'string' };
const strict = (...names: string[]) => ({
  type: 'object',
  additionalProperties: false,
  properties: Object.fromEntries(names.map((name) => [name, text])),
});

const rename: Handler = async ({ repositories }, { personId }) => ({
  saved: await repositories.people.changeSettings(asPersonId(personId), { displayName: 'New' }),
});

const SAMPLES = {
  [`GET ${PEOPLE}`]: {
    entry: { who: 'each-their-own' },
    access: 'signed-in',
    handler: ({ repositories }, { actor }) => repositories.people.listFor(actor.accountId),
  },
  [`GET ${ONE}`]: {
    entry: { who: 'view' },
    access: { person: 'view' },
    handler: ({ repositories }, { personId }) => repositories.people.find(asPersonId(personId)),
  },
  [`GET ${ONE}/requests`]: {
    entry: { who: 'view', query: { search: 'mark' } },
    access: { person: 'view' },
    schema: { querystring: strict('search') },
    handler: ({ repositories }, { personId }) => repositories.requests.list(asPersonId(personId)),
  },
  [`GET ${ONE}/requests/:ref`]: {
    entry: { who: 'view' },
    access: { person: 'view' },
    handler: async ({ repositories }, { personId, ref }, reply) =>
      (await repositories.requests.find(asPersonId(personId), asRequestRef(ref))) ??
      notFound(reply),
  },
  [`PUT ${ONE}`]: { entry: { who: 'manage' }, access: { person: 'manage' }, handler: rename },
  [`POST ${ONE}/jobs`]: {
    entry: { who: 'manage' },
    access: { person: 'manage' },
    handler: ({ container }, { actor, personId }) =>
      container.jobStarts.add(actor, asPersonId(personId), 'prepare'),
  },
  [`GET ${ONE}/jobs/:jobId`]: {
    entry: { who: 'view' },
    access: { person: 'view' },
    handler: async ({ repositories }, { personId, jobId }, reply) =>
      (await repositories.jobRepository.find(asPersonId(personId), asJobId(jobId))) ??
      notFound(reply),
  },
  [`PUT ${ONE}/replies`]: {
    entry: { who: 'manage', body: ({ replyId }) => ({ replyId }) },
    access: { person: 'manage' },
    schema: { body: strict('replyId') },
    handler: async ({ repositories, container }, { personId }, reply, { body }) => {
      const id = asReplyId((body as Things).replyId);
      const now = container.clock.now();
      const isThere = await repositories.replies.markRead(asPersonId(personId), id, now);
      return isThere ? { isRead: true } : notFound(reply);
    },
  },
  [`DELETE ${ONE}/consent`]: {
    entry: { who: 'take-back-consent' },
    access: { person: 'view' },
    handler: async ({ container, repositories }, { actor, personId }, reply) => {
      const [id, at] = [asPersonId(personId), container.clock.now()];
      const { allowed } = await container.access.authorise(actor, id, 'take-back-consent');
      if (!allowed) return notAllowed(reply);
      return { done: await repositories.people.takeBackConsent(id, { by: actor.accountId, at }) };
    },
  },
  [`GET ${ONE}/mailbox`]: {
    entry: { who: 'manage' },
    access: { person: 'manage' },
    handler: async ({ database }, { personId }) => {
      const stored = await credentialRepositoryFor(database).listMailConnections(
        asPersonId(personId),
      );
      return stored.map(({ id, settings }) => ({ id, settings }));
    },
  },
  [`DELETE ${ONE}/mailbox`]: {
    entry: { who: 'owner' },
    access: { person: 'manage' },
    handler: async ({ database, repositories }, { actor, personId }, reply) => {
      const id = asPersonId(personId);
      const owner = await repositories.accessRepository.findOwner(id);
      if (owner !== actor.accountId) return notAllowed(reply);
      await credentialRepositoryFor(database).removeMailConnection(id, ANN.things.connectionId);
      return { done: true };
    },
  },
  'GET /api/sample/messages/:messageId': {
    entry: { who: 'view' },
    access: 'signed-in',
    handler: async ({ repositories }, { actor, messageId }, reply) =>
      (await repositories.events.find(actor.accountId, asEventId(messageId))) ?? notFound(reply),
  },
  'GET /api/sample/channels/:channelId': {
    entry: { who: 'whose-it-is' },
    access: 'signed-in',
    handler: async ({ database }, { actor, channelId }, reply) => {
      const { channels } = await createChannelRepository(database).list(actor.accountId);
      return channels.find(({ id }) => id === channelId) ?? notFound(reply);
    },
  },
  'GET /api/sample/accounts': {
    entry: { who: 'admin' },
    access: 'admin',
    handler: ({ database: { db, schema } }) => db.select().from(schema.account),
  },
} as const satisfies Readonly<Record<string, Sample>>;
type SampleName = keyof typeof SAMPLES;

const limit = { timeout: MATRIX_TIME_LIMIT_MS };

/** What the matrix says about this route on the real server. */
async function saidAbout(name: string, sample: Sample): Promise<string> {
  const worlds = await makeWorlds((app, parts) => {
    const [method = '', url = ''] = name.split(' ');
    app.route({
      method,
      url,
      config: { access: sample.access },
      ...(sample.schema === undefined ? {} : { schema: sample.schema }),
      handler: (request, reply) => {
        const actor = request.actor ?? { accountId: asAccountId('nobody'), role: 'user' };
        return sample.handler(parts, { ...(request.params as Things), actor }, reply, request);
      },
    });
  });
  onTestFinished(() => worlds.remove());
  return (await problemsOf(name, sample.entry, worlds)).join('\n');
}

describe('[isolation-rule-2] the access matrix has nothing to say about a route that is right', () => {
  it.each(Object.entries<Sample>(SAMPLES))('%s', limit, async (name, sample) => {
    expect(await saidAbout(name, sample)).toBe('');
  });
});

/** Looks only for the id, and forgets whose it is. */
const anyJob: Handler = async ({ database: { db, schema } }, { jobId }, reply) =>
  (await db.select().from(schema.job)).find(({ id }) => id === jobId) ?? notFound(reply);
const anyMessage: Handler = async ({ database: { db, schema } }, { messageId }, reply) =>
  (await db.select().from(schema.event)).find(({ id }) => id === messageId) ?? notFound(reply);

const MISTAKES: readonly (readonly [string, SampleName, Partial<Sample>, readonly string[]])[] = [
  [
    'a route without its check',
    'GET /api/sample/messages/:messageId',
    { handler: anyMessage },
    [
      'Ben, with whom Ann is not shared: the status has to be 404, and is 200',
      'an admin with whom Ann is not shared: the status has to be 404, and is 200',
      'the answer has something in it that is not for them: personId of ann',
    ],
  ],
  [
    'a route that anybody can use without signing in',
    'GET /api/sample/accounts',
    { access: 'public' },
    ['somebody who is not signed in: the status has to be 401, and is 200'],
  ],
  [
    'a route for admins that every account can use',
    'GET /api/sample/accounts',
    { access: 'signed-in' },
    ['Ann: the status has to be 403, and is 200'],
  ],
  [
    'a right that is too low',
    `PUT ${ONE}`,
    { access: { person: 'view' } },
    [
      'a helper of Ann with "view": the status has to be 403, and is 200',
      'a helper of Ann with "view" and "take-back-consent": the status has to be 403, and is 200',
    ],
  ],
  [
    'a right that is too high',
    `GET ${ONE}`,
    { access: { person: 'manage' } },
    ['a helper of Ann with "view": the status has to be a success, and is 403'],
  ],
  [
    'a permission that nobody asks for',
    `DELETE ${ONE}/consent`,
    { access: { person: 'manage' }, handler: rename },
    [
      'a helper of Ann with "manage": the status has to be 403, and is 200',
      'a helper of Ann with "view" and "take-back-consent": the status has to be a success, and is 403',
    ],
  ],
  [
    'a helper who can do what is only for the owner',
    `DELETE ${ONE}/mailbox`,
    { handler: rename },
    ['a helper of Ann with "manage": the status has to be 403, and is 200'],
  ],
  [
    'an admin who may see everybody',
    'GET /api/sample/messages/:messageId',
    {
      handler: (parts, its, ...rest) =>
        its.actor.role === 'admin'
          ? anyMessage(parts, its, ...rest)
          : SAMPLES['GET /api/sample/messages/:messageId'].handler(parts, its, rest[0]),
    },
    ['an admin with whom Ann is not shared: the status has to be 404, and is 200'],
  ],
  [
    '"not allowed" in place of "not found"',
    'GET /api/sample/messages/:messageId',
    {
      handler: async ({ repositories }, { actor, messageId }, reply) =>
        (await repositories.events.find(actor.accountId, asEventId(messageId))) ??
        notAllowed(reply),
    },
    ['Ben, with whom Ann is not shared: the status has to be 404, and is 403'],
  ],
  [
    'a refusal with other words when the thing exists',
    'GET /api/sample/messages/:messageId',
    {
      handler: async (parts, its, reply, request) => {
        const { events } = parts.repositories;
        const own = await events.find(its.actor.accountId, asEventId(its.messageId));
        if (own !== undefined) return own;
        await anyMessage(parts, its, reply, request);
        if (!reply.sent) await reply.code(404).send({ message: 'Not yours' });
        return reply;
      },
    },
    ['Ben, with whom Ann is not shared: the answer tells that the thing exists'],
  ],
  [
    "a thing of Ben's that is found under Ann",
    `GET ${ONE}/jobs/:jobId`,
    { handler: anyJob },
    [
      "Ann, with the id of something of Ben's: the status has to be 404, and is 200",
      "Ann, with the id of something of Ben's: the answer has something in it that is not for them",
    ],
  ],
  [
    "a thing of Ben's in the body that gets another answer than one that does not exist",
    `PUT ${ONE}/replies`,
    {
      handler: async ({ database: { db, schema } }, _its, reply, { body }) => {
        const { replyId } = body as Things;
        const isThere = (await db.select().from(schema.reply)).some(({ id }) => id === replyId);
        return isThere ? { isRead: false } : notFound(reply);
      },
    },
    ["Ann, with the id of something of Ben's: the answer tells that the thing exists"],
  ],
  [
    'a list of everybody',
    `GET ${PEOPLE}`,
    { handler: ({ database: { db, schema } }) => db.select().from(schema.person) },
    [
      'Ann: the answer has something in it that is not for them: mark-of-person-ben',
      'Ben, with whom Ann is not shared: the answer has something in it that is not for them: mark-of-person-ann',
      'an admin with whom Ann is not shared: the answer has something in it that is not for them',
    ],
  ],
  [
    'a refusal that comes after the change',
    'GET /api/sample/messages/:messageId',
    {
      handler: async (parts, its, reply, request) => {
        await rename(parts, { ...its, personId: ANN.things.personId }, reply, request);
        return SAMPLES['GET /api/sample/messages/:messageId'].handler(parts, its, reply);
      },
    },
    ['Ben, with whom Ann is not shared: it was refused, and has changed something: person'],
  ],
  [
    'a change of more than the person in the address',
    `PUT ${ONE}`,
    {
      handler: async ({ database: { db, schema } }) => {
        await db.update(schema.person).set({ displayName: 'New' });
        return { saved: true };
      },
    },
    ['Ann: it has changed something that is not theirs: person'],
  ],
  [
    'a password that comes out again',
    `GET ${ONE}/mailbox`,
    {
      handler: async ({ container, database }, { personId: id }) => {
        const personId = asPersonId(id);
        const [stored] = await credentialRepositoryFor(database).listMailConnections(personId);
        const connectionId = stored?.id ?? '';
        const context = { kind: 'mail-connection', personId, connectionId } as const;
        return { id, password: container.secretBox.open(stored?.sealedSecret ?? '', context) };
      },
    },
    ['Ann: the answer has something in it that is not for them: mark-of-secret-ann'],
  ],
  [
    'an answer for every account that has something of a person in it',
    `GET ${PEOPLE}`,
    { entry: { who: 'signed-in' } },
    ["Ann: the answer is about somebody (personId of ann), so 'signed-in' does not fit"],
  ],
  [
    'a request in the matrix that does not work',
    `GET ${ONE}/requests`,
    { entry: { who: 'view', query: { other: 'mark' } } },
    ['Ann: the status has to be a success, and is 400'],
  ],
  [
    'an answer in which nobody could see a leak',
    `GET ${ONE}`,
    { handler: () => ({ status: 'ok' }) },
    [
      'Ann: the answer has nothing of hers in it, so the matrix cannot notice when somebody else gets it',
    ],
  ],
];

describe('[isolation-rule-2] the access matrix notices', () => {
  it.each(MISTAKES)('%s', limit, async (_what, name, mistake, expected) => {
    const said = await saidAbout(name, { ...SAMPLES[name], ...mistake });
    for (const each of expected) expect(said).toContain(each);
  });

  it('a HEAD route with another check than its GET route', limit, async () => {
    const [name, right] = ['GET /api/sample/accounts', SAMPLES['GET /api/sample/accounts']];
    const worlds = await makeWorlds((app) => {
      const url = '/api/sample/accounts';
      const handler = () => ({});
      app.route({ method: 'HEAD', url, config: { access: 'public' }, handler });
      app.route({ method: 'GET', url, config: { access: 'admin' }, handler });
    });
    onTestFinished(() => worlds.remove());
    const said = (await problemsOf(name, right.entry, worlds)).join('\n');
    expect(said).toContain('HEAD /api/sample/accounts, asked by Ann: the status has to be 403');
    expect(said).not.toContain('GET /api');
  });
});

describe('[endpoint-coverage] the access matrix says what is missing', () => {
  const route = (method: string, url: string) =>
    ({ method, url, access: 'public', ignoresUnknownQuery: false }) as const;
  const routes = [route('HEAD', '/healthz'), route('GET', '/healthz'), route('PUT', '/api/new')];
  const [known, added] = [
    { 'GET /healthz': { who: 'anyone' } },
    { 'PUT /api/new': { who: 'admin' } },
  ] as const;

  it('when a route has no entry', () => {
    expect(gapsIn(known, routes)).toEqual([
      'PUT /api/new is not in the access matrix. Add who may use it, and a request that works, to ' +
        'apps/server/src/http/isolation/entries.test-helper.ts. How to do that is in ' +
        'docs/architecture/testing.md, "A new route"',
    ]);
    expect(gapsIn({ ...known, ...added }, routes)).toEqual([]);
  });

  it('when an entry has no route', () => {
    expect(gapsIn({ ...known, ...added, 'GET /api/old': { who: 'admin' } }, routes)).toEqual([
      'GET /api/old is in the access matrix, but the server has no such route. Take it out of ' +
        'apps/server/src/http/isolation/entries.test-helper.ts',
    ]);
  });

  it('when a HEAD route is there without its GET route', () => {
    expect(gapsIn({}, [route('HEAD', '/api/new')])).toEqual([
      expect.stringContaining('HEAD /api/new is not in the access matrix'),
    ]);
  });

  it('when an address names a thing that Ann does not have there', async () => {
    const said = await problemsOf(
      'GET /api/sample/:keyId',
      { who: 'view' },
      { open: () => Promise.reject(new Error('Not needed')) },
    );
    expect(said).toEqual([
      'GET /api/sample/:keyId: the matrix does not know :keyId. Add keyId to Things in ' +
        'apps/server/src/http/isolation/callers.test-helper.ts, and the thing itself to ' +
        'apps/server/src/http/isolation/stored.test-helper.ts',
    ]);
  });
});
