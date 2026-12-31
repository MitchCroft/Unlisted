import Fastify, { type FastifyInstance } from 'fastify';
import { installVisitorAddress } from './app-visitor-address.js';
import { installSignInRoutes } from './auth/sign-in-routes.js';
import type { Container, JobParts } from './compose.js';
import { installAccessGate } from './http/access/access-gate.js';
import { errorReplies } from './http/errors.js';
import { installSecurityHeaders } from './http/security-headers.js';
import { installMailboxRoutes } from './mailbox/mailbox-routes.js';
import { installPeopleRoutes } from './people/people-routes.js';
import { installRequestsRoutes } from './requests/requests-routes.js';
import { installWebApp } from './web/serve-web-app.js';

/**
 * Builds the HTTP app from an already composed container. It never builds its own dependencies. `holdOf`
 * comes from the jobs. Left out, as in most tests, nobody's work is on hold.
 */
export function buildApp(
  container: Container,
  { holdOf = () => Promise.resolve(undefined) }: Partial<Pick<JobParts, 'holdOf'>> = {},
): FastifyInstance {
  const errors = errorReplies(container.logger);
  const app = Fastify({
    logger: false,
    // Refuse undeclared fields. Fastify's default is to drop them silently and carry on.
    ajv: { customOptions: { removeAdditional: false } },
    frameworkErrors: errors.beforeRouting,
    logController: errors.afterSending,
    // `trustProxy` stays off, also behind a proxy: see app-visitor-address.ts.
  });
  errors.install(app);
  installSecurityHeaders(app);
  installVisitorAddress(app, container);

  // Before any route: every route must declare who may use it, or the server does not start.
  installAccessGate(app, container);

  app.get('/healthz', { config: { access: 'public' } }, () => ({
    status: 'ok',
    time: container.clock.now().toISOString(),
  }));
  installSignInRoutes(app, container);
  installPeopleRoutes(app, container);
  installMailboxRoutes(app, container);
  installRequestsRoutes(app, container, holdOf);

  installWebApp(app, container.webApp);
  return app;
}
