import Fastify, { type FastifyInstance } from 'fastify';
import { installVisitorAddress } from './app-visitor-address.js';
import { installAuditRoutes } from './audit/audit-routes.js';
import { installConnectingRoutes } from './auth/connecting-routes.js';
import { installServiceSignInRoutes } from './auth/service-sign-in-routes.js';
import { installFirstPasswordRoutes } from './auth/first-password-routes.js';
import { installOwnPasswordRoute } from './auth/own-password-routes.js';
import { installSignInRoutes } from './auth/sign-in-routes.js';
import type { Container, JobParts } from './compose.js';
import { installAccessGate } from './http/access/access-gate.js';
import { errorReplies } from './http/errors.js';
import { installSecurityHeaders } from './http/security-headers.js';
import { installInvitationRoutes } from './auth/invitation-routes.js';
import { installLinkRoutes } from './auth/link-routes.js';
import { installPasswordLinkRoutes } from './auth/password-link-routes.js';
import { installLettersRoutes } from './letters/letters-routes.js';
import { installAnswersRoutes } from './replies/answers-routes.js';
import { installRepliesRoutes } from './replies/replies-routes.js';
import { installMailboxRoutes } from './mailbox/mailbox-routes.js';
import { installAccountRoutes } from './accounts/account-routes.js';
import { installMailServerRoutes } from './mail-servers/mail-server-routes.js';
import { installChannelRoutes } from './notifications/channel-routes.js';
import { installMessageRoutes } from './notifications/message-routes.js';
import { installOnHoldRoutes } from './on-hold/on-hold-routes.js';
import { installPeopleRoutes } from './people/people-routes.js';
import { installRequestsRoutes } from './requests/requests-routes.js';
import { installStartCheckRoutes } from './start-check/start-check-routes.js';
import type { StartCheck } from './start-check/start-check.js';
import { installWebApp } from './web/serve-web-app.js';

/**
 * Builds the HTTP app from an already composed container. It never builds its own dependencies. `holdOf` and
 * `wentSoFar` come from the jobs. Left out, as in most tests, nobody's work is on hold, and nothing is known of
 * a send before its end. Without `onHold`, `outside` and `startCheck` the routes that need them are not there.
 */
export function buildApp(
  container: Container,
  {
    holdOf = () => Promise.resolve(undefined),
    wentSoFar = () => Promise.resolve([]),
    onHold,
    outside,
    startCheck,
  }: Partial<Pick<JobParts, 'holdOf' | 'wentSoFar' | 'onHold' | 'outside'>> & {
    readonly startCheck?: StartCheck;
  } = {},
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
  installOwnPasswordRoute(app, container);
  installServiceSignInRoutes(app, container);
  installConnectingRoutes(app, container);
  installFirstPasswordRoutes(app, container);
  installPeopleRoutes(app, container);
  installMailboxRoutes(app, container);
  installRequestsRoutes(app, container, holdOf);
  installLettersRoutes(app, container, { holdOf, wentSoFar });
  if (onHold !== undefined) installOnHoldRoutes(app, onHold);
  installAccountRoutes(app, container);
  installInvitationRoutes(app, container);
  installPasswordLinkRoutes(app, container);
  installLinkRoutes(app, container);
  installMailServerRoutes(app, container);
  installRepliesRoutes(app, container);
  installAnswersRoutes(app, container);
  installAuditRoutes(app, container);
  installMessageRoutes(app, container);
  installChannelRoutes(app, container, outside);
  if (startCheck !== undefined) installStartCheckRoutes(app, startCheck);

  installWebApp(app, container.webApp);
  return app;
}
