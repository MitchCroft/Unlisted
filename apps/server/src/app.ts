import Fastify, { type FastifyInstance } from 'fastify';
import type { Container } from './compose.js';
import { installAccessGate } from './http/access/access-gate.js';

/** Builds the HTTP app from an already composed container. It never builds its own dependencies. */
export function buildApp(container: Container): FastifyInstance {
  const app = Fastify({
    logger: false,
    // Refuse undeclared fields. Fastify's default is to drop them silently and carry on.
    ajv: { customOptions: { removeAdditional: false } },
  });

  // Before any route: every route must declare who may use it, or the server does not start.
  installAccessGate(app, container);

  app.get('/healthz', { config: { access: 'public' } }, () => ({
    status: 'ok',
    time: container.clock.now().toISOString(),
  }));

  return app;
}
