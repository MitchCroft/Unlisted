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

const HEADERS = {
  'content-security-policy': POLICY,
  // The browser goes by the type that the server names, and does not guess.
  'x-content-type-options': 'nosniff',
  // No other website learns the address of the app from a link. With this, a form that the browser sends
  // by itself says `Origin: null`. What a script sends with `fetch` has the right one.
  'referrer-policy': 'no-referrer',
  // As `frame-ancestors`, for what does not know that.
  'x-frame-options': 'DENY',
} as const;

/** A year. Only for the app's own name, because it does not know about others below it. */
const ONLY_HTTPS = { 'strict-transport-security': 'max-age=31536000' } as const;

export type SecurityHeaders = Readonly<Record<string, string>>;

/** The headers of every answer, errors included. The app itself speaks only http, also behind a proxy. */
export function securityHeaders(baseUrl: string): SecurityHeaders {
  return baseUrl.startsWith('https:') ? { ...HEADERS, ...ONLY_HTTPS } : HEADERS;
}

/**
 * Install it before anything that can answer a request. No hook runs for an address that cannot be read,
 * so http/errors.ts adds the headers to those answers. Two have none, and both are a fixed sentence in
 * JSON: to something that is not HTTP, and to a request that comes while the server stops.
 */
export function installSecurityHeaders(app: FastifyInstance, headers: SecurityHeaders): void {
  app.addHook('onRequest', (_request, reply, done) => {
    reply.headers(headers);
    done();
  });
}
