import { timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { PAGE_HEADER } from '@unlisted/core';

/**
 * Whether a request that changes something comes from a page of the app. A browser sends the cookie of the
 * session along with requests that another website makes, so the cookie alone does not say so.
 *
 * There are two checks. Each is enough against a browser that works as it should:
 *
 * - `Origin` is written by the browser, and no page can change it. It has to be exactly BASE_URL. What a
 *   proxy says about the host counts for nothing, so this is the same with and without one.
 * - The token of the session, which only a page of the app can read. Signing in and the setup need none,
 *   because there is no session yet.
 */

/** They change nothing, so they need no check. Any other method does, also one that nobody has heard of. */
const ONLY_READS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

export const changesSomething = ({ method }: Pick<FastifyRequest, 'method'>): boolean =>
  !ONLY_READS.has(method);

/** Without `Origin`, nobody can tell. All browsers of the last years send it with such a request. */
export const isFromTheApp = (
  { headers }: Pick<FastifyRequest, 'headers'>,
  baseUrl: string,
): boolean => headers.origin === baseUrl;

/** Whether the request has the token that belongs to who asks. Never, if `asker` came without one. */
export function hasPageToken(
  { headers }: Pick<FastifyRequest, 'headers'>,
  asker: unknown,
): boolean {
  const given = headers[PAGE_HEADER];
  const expected =
    typeof asker === 'object' && asker !== null && 'pageToken' in asker ? asker.pageToken : '';
  if (typeof given !== 'string' || typeof expected !== 'string' || expected === '') return false;
  const [one, other] = [Buffer.from(given), Buffer.from(expected)];
  return one.length === other.length && timingSafeEqual(one, other);
}
