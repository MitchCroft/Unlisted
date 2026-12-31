import type { FastifyInstance } from 'fastify';

/**
 * What the browser may do with an answer of the app. Everything comes from the app itself, and no script or
 * style is written into a page, so nothing else is allowed (docs/design.md, Look).
 */
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

const HEADERS = {
  'content-security-policy': POLICY,
  // For what does not read `frame-ancestors`: no other website can put a page of the app into its own.
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  // Links to companies do not tell them where the app is. Not `no-referrer`: a browser then leaves out the
  // origin of a form of the app too, and the check for forged requests would refuse it.
  'referrer-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  // Answers are about a person. A route for files that never change can say otherwise.
  'cache-control': 'no-store',
} as const;

/** A year. Only for the app's own name, because it does not know about others below it. */
const ONLY_HTTPS = { 'strict-transport-security': 'max-age=31536000' } as const;

/** The headers of every answer, errors included. */
export function securityHeaders(baseUrl: string): Readonly<Record<string, string>> {
  // Over plain http a browser ignores it, and it would lock out whoever goes on without https.
  return baseUrl.startsWith('https:') ? { ...HEADERS, ...ONLY_HTTPS } : HEADERS;
}

/**
 * Install it before anything that can refuse a request. No hook runs for an address that cannot even be
 * read, so whoever answers that has to add the headers as well.
 */
export function installSecurityHeaders(
  app: FastifyInstance,
  headers: ReturnType<typeof securityHeaders>,
): void {
  app.addHook('onRequest', (_request, reply, done) => {
    reply.headers(headers);
    done();
  });
}
