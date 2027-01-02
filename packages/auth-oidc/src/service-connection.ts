import { ServiceSignInError } from '@unlisted/core';
import {
  OutboundError,
  askOutside,
  unlessStopped as unlessStoppedWith,
  type OutboundParts,
} from '@unlisted/outbound';
import type { CustomFetch } from 'openid-client';

export {
  onlyInternetAddresses,
  type ConnectionRule,
  type ConnectionTarget,
} from '@unlisted/outbound';

export type ServiceConnectionParts = OutboundParts;

/** From the first lookup of the name to the last byte of the answer. */
export const ANSWER_LIMIT_MS = 10_000;
/** Somebody in 5,000 groups with long names takes about a third of this. */
export const LARGEST_ANSWER_BYTES = 1024 * 1024;

/** Statuses for which an answer has no body, and for which a `Response` must not get one. */
const WITHOUT_BODY: readonly number[] = [204, 205];

/**
 * How the library asks the service for something, in the place of `fetch`: with `askOutside`, which looks at
 * each address before it connects. What goes wrong here is a `ServiceSignInError`.
 */
export function fetchFromService(parts: ServiceConnectionParts): CustomFetch {
  const limits = { answerMs: ANSWER_LIMIT_MS, answerBytes: LARGEST_ANSWER_BYTES };
  return async (url, { method, headers, body, signal }) => {
    const text = body instanceof URLSearchParams ? body.toString() : undefined;
    const question = { url, method, headers, body: text, signal };
    const answer = await askOutside(parts, limits, question).catch((error: unknown) => {
      throw error instanceof OutboundError
        ? new ServiceSignInError(error.problem, error.code)
        : error;
    });
    const kept = new Headers();
    for (const name of ['content-type', 'www-authenticate'] as const) {
      const value = answer.headers[name];
      if (value !== undefined) kept.set(name, value);
    }
    const { status } = answer;
    return new Response(WITHOUT_BODY.includes(status) ? null : new Uint8Array(answer.body), {
      status,
      headers: kept,
    });
  };
}

/** Rejects as soon as `stop` comes, also if `work` never ends. */
export const unlessStopped = <Result>(work: Promise<Result>, stop: AbortSignal): Promise<Result> =>
  unlessStoppedWith(work, stop, () => new ServiceSignInError('no-answer'));
