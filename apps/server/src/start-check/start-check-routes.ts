import { ROUTES } from '@unlisted/core';
import type { FastifyInstance } from 'fastify';
import { addRoute, withStatus } from '../http/shared-route.js';
import type { StartCheck } from './start-check.js';

/** The check after the first start, for admins only. */
export function installStartCheckRoutes(app: FastifyInstance, startCheck: StartCheck): void {
  addRoute(app, ROUTES.startCheck, async ({ actor, query }) => {
    const answer = await startCheck.look(actor, query.openedAt);
    if (answer === undefined) throw withStatus(403);
    return answer;
  });
}
