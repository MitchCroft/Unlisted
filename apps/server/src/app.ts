import Fastify, { type FastifyInstance } from 'fastify';
import type { Container } from './compose.js';

/** Builds the HTTP app from an already composed container. It never builds its own dependencies. */
export function buildApp(container: Container): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get('/healthz', () => ({ status: 'ok', time: container.clock.now().toISOString() }));

  return app;
}
