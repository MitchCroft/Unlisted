import type { FastifyInstance } from 'fastify';

/**
 * What a page of the app may do. Everything comes from the app itself, and no script or style is written
 * into a page, so nothing else is allowed (docs/design.md, The look). The shared parts of the web app were
 * tried with exactly this in #365.
 */
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * The headers of every answer, errors included. `Strict-Transport-Security` is left to the reverse proxy
 * on purpose, because it counts for the whole host name on every port (docs/design.md, Network and
 * reverse proxy).
 */
export const SECURITY_HEADERS = {
  'content-security-policy': POLICY,
  // The browser goes by the type that the server names, and does not guess.
  'x-content-type-options': 'nosniff',
  // No other website learns the address of the app from a link. With this, a form that the browser sends
  // by itself says `Origin: null`. What a script sends with `fetch` has the right one.
  'referrer-policy': 'no-referrer',
  // As `frame-ancestors`, for what does not know that.
  'x-frame-options': 'DENY',
} as const;

/**
 * Install it before anything that can answer a request. No hook runs for an address that cannot be read,
 * so http/errors.ts adds the headers to those answers. Without them is only what never reaches the app:
 * what Node refuses by itself, such as something that is not HTTP or an address that is too long, and
 * what comes while the server stops. All of that is fixed text.
 */
export function installSecurityHeaders(app: FastifyInstance): void {
  app.addHook('onRequest', (_request, reply, done) => {
    reply.headers(SECURITY_HEADERS);
    done();
  });
}
