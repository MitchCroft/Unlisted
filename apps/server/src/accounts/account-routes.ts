import {
  ROUTES,
  asAccountId,
  type AccountAnswer,
  type AccountId,
  type AccountsAnswer,
  type ChangeAccountResult,
  type ListedAccount,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Container } from '../compose.js';
import { addRoute, refuse, withStatus, type HttpRefusal } from '../http/shared-route.js';

/** The page "Accounts" of the admins. */
export function installAccountRoutes(
  app: FastifyInstance,
  { accounts, config }: Pick<Container, 'accounts' | 'config'>,
): void {
  const { service, waysToSignIn } = config;

  addRoute(app, ROUTES.accounts, async ({ actor }): Promise<AccountsAnswer> => {
    const found = await accounts.list(actor);
    if (!found.ok) throw withStatus(403);
    return {
      accounts: found.accounts.map(toAnswer),
      takesPasswords: waysToSignIn.password,
      service: service && { name: service.name, adminGroup: service.rules.adminGroup },
    };
  });

  addRoute(app, ROUTES.disableAccount, async ({ actor, params, reply }) =>
    say(reply, await accounts.disable(actor, idIn(params))),
  );
  addRoute(app, ROUTES.enableAccount, async ({ actor, params, reply }) =>
    say(reply, await accounts.enable(actor, idIn(params))),
  );
  addRoute(app, ROUTES.setRole, async ({ actor, params, body, reply }) =>
    say(reply, await accounts.setRole(actor, idIn(params), body.role)),
  );
}

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Any other text is the id of no account, and a database must not be asked about it. */
function idIn({ account = '' }: { readonly account?: string }): AccountId {
  if (!ID.test(account)) throw withStatus(404);
  return asAccountId(account);
}

/** Field by field, so that nothing new in it is sent without somebody deciding that. */
const toAnswer = (its: ListedAccount): AccountAnswer => ({
  id: its.id,
  displayName: its.displayName,
  email: its.email,
  role: its.role,
  status: its.status,
  signsInWith: {
    password: its.signsInWith.password,
    service: its.signsInWith.service,
    anotherService: its.signsInWith.anotherService,
  },
  canSignIn: its.canSignIn,
  isLastAdmin: its.isLastAdmin,
  serviceDecides: its.serviceDecides,
});

const REFUSALS = {
  'last-admin': {
    statusCode: 409,
    message: 'This is the last admin who can sign in, so nothing was changed',
    reason: 'last-admin',
    details: {},
  },
  'service-decides': {
    statusCode: 409,
    message: 'The sign-in service says who is an admin, so nothing was changed',
    reason: 'service-decides',
    details: {},
  },
} satisfies Record<string, HttpRefusal>;

function say(reply: FastifyReply, result: ChangeAccountResult): FastifyReply {
  if (result.ok) return reply.code(204).send();
  if (result.reason === 'not-allowed') throw withStatus(403);
  if (result.reason === 'no-such-account') throw withStatus(404);
  return refuse(reply, REFUSALS[result.reason]);
}
