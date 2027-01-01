import { ServiceSignInError, type ServiceSignInProblem } from '@unlisted/core';
import {
  AuthorizationResponseError,
  ResponseBodyError,
  WWWAuthenticateChallengeError,
} from 'openid-client';

/** What a service can say about a request, in the words of RFC 6749 and OpenID Connect Core 1.0. */
const WORDS_OF_A_SERVICE: ReadonlySet<string> = new Set([
  'account_selection_required',
  'consent_required',
  'interaction_required',
  'invalid_client',
  'invalid_grant',
  'invalid_request',
  'invalid_request_object',
  'invalid_request_uri',
  'invalid_scope',
  'login_required',
  // A word of Keycloak, for a person or an app that may not have `offline_access`.
  'not_allowed',
  'registration_not_supported',
  'request_not_supported',
  'request_uri_not_supported',
  'server_error',
  'temporarily_unavailable',
  'unauthorized_client',
  'unsupported_grant_type',
  'unsupported_response_type',
]);

/** The ones among them that have a word of their own here. */
const SAID_BY_THE_SERVICE: Readonly<Record<string, ServiceSignInProblem>> = {
  access_denied: 'denied',
  invalid_client: 'client-refused',
  unauthorized_client: 'client-refused',
  invalid_grant: 'code-refused',
};

/** The same about somebody who is signed in already. Most of them say that they have to come themselves. */
const SAID_ABOUT_A_SESSION: Readonly<Record<string, ServiceSignInProblem>> = {
  ...SAID_BY_THE_SERVICE,
  invalid_grant: 'refresh-refused',
  unauthorized_client: 'refresh-not-allowed',
  unsupported_grant_type: 'refresh-not-allowed',
  account_selection_required: 'denied',
  consent_required: 'denied',
  interaction_required: 'denied',
  login_required: 'denied',
};

const ABOUT_A_CLAIM: Readonly<Record<string, ServiceSignInProblem>> = {
  nonce: 'proof-login',
  iss: 'proof-issuer',
  aud: 'proof-audience',
  azp: 'proof-audience',
};

/** What the app was asking for when something went wrong. */
export interface Asking {
  /** Whether it was showing its client id and secret, so that a refusal is about those. */
  readonly withSecret: boolean;
  /** The state of this login. */
  readonly state?: string;
  /** What was asked for that the operator has not set, and that the login works without. */
  readonly canDoWithout?: 'refresh' | undefined;
  /** It brings a refresh token, and no browser is there. */
  readonly isAboutSession?: boolean;
}

/**
 * Runs something of the library, and throws only a `ServiceSignInError`. The library puts what it was
 * looking at into its errors, such as tokens, the state and the whole proof, so nothing of them is kept but
 * a code, and the address that the service gives itself if that is the wrong one.
 */
export async function withoutSecrets<Result>(
  asking: Asking,
  work: () => Promise<Result>,
): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    throw problemIn(error, asking);
  }
}

function problemIn(error: unknown, asking: Asking): ServiceSignInError {
  const { withSecret, state } = asking;
  const { own, detail } = partsOf(error);
  if (own !== undefined) return own;
  if (error instanceof AuthorizationResponseError || error instanceof ResponseBodyError) {
    return saidByTheService(error, asking);
  }
  const code = codeOf(error);
  if (error instanceof WWWAuthenticateChallengeError) {
    const isAboutSecret = withSecret && error.status === 401;
    return new ServiceSignInError(isAboutSecret ? 'client-refused' : 'answer-unusable', code);
  }
  const problem = problemFor(code, detail, state) ?? 'answer-unusable';
  return new ServiceSignInError(problem, code, issuerIn(detail));
}

/** What the service calls itself, if that is what the library was comparing. */
function issuerIn({ attribute, body }: Readonly<Record<string, unknown>>): string | undefined {
  if (attribute !== 'issuer' || typeof body !== 'object' || body === null) return undefined;
  return 'issuer' in body && typeof body.issuer === 'string' ? body.issuer : undefined;
}

function saidByTheService(
  error: AuthorizationResponseError | ResponseBodyError,
  { canDoWithout, isAboutSession = false }: Asking,
): ServiceSignInError {
  const word = error.error;
  const code = WORDS_OF_A_SERVICE.has(word) ? word.toUpperCase() : undefined;
  // Some say that the app may not do this when its secret is wrong. Then the status is this one.
  if (word === 'unauthorized_client' && statusOf(error) === 401) {
    return new ServiceSignInError('client-refused', code);
  }
  // Services have several words for it. Whoever has said no there, in the browser, is not sent back to it.
  const hasPersonSaidNo = word === 'access_denied' && error instanceof AuthorizationResponseError;
  if (canDoWithout === 'refresh' && word !== 'invalid_client' && !hasPersonSaidNo) {
    return new ServiceSignInError('refresh-not-given', code);
  }
  const words = isAboutSession ? SAID_ABOUT_A_SESSION : SAID_BY_THE_SERVICE;
  const problem = Object.hasOwn(words, word) ? words[word] : undefined;
  return new ServiceSignInError(problem ?? 'service-refused', code);
}

const statusOf = (error: AuthorizationResponseError | ResponseBodyError): number | undefined =>
  error instanceof ResponseBodyError ? error.status : undefined;

/** By the codes of the library, and by which things it says it was comparing. */
function problemFor(
  code: string | undefined,
  detail: Readonly<Record<string, unknown>>,
  state: string | undefined,
): ServiceSignInProblem | undefined {
  switch (code) {
    case 'OAUTH_HTTP_REQUEST_FORBIDDEN':
      return 'not-encrypted';
    case 'OAUTH_JWT_TIMESTAMP_CHECK_FAILED':
      return 'proof-time';
    case 'OAUTH_JWT_CLAIM_COMPARISON_FAILED':
      return ABOUT_A_CLAIM[String(detail['claim'])];
    case 'OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED':
      return detail['attribute'] === 'sub' ? 'another-person' : 'another-issuer';
    case 'OAUTH_KEY_SELECTION_FAILED':
      return 'proof-not-signed';
    case 'OAUTH_UNSUPPORTED_OPERATION':
      return 'alg' in detail ? 'proof-algorithm' : undefined;
    case 'OAUTH_INVALID_RESPONSE':
      if ('signature' in detail) return 'proof-not-signed';
      if ('header' in detail) return 'proof-algorithm';
      if (!('parameters' in detail)) return undefined;
      // What is left is about the return address, where the library looks at `iss` and then at `state`.
      return state !== undefined && detail['expected'] === state
        ? 'another-login'
        : 'another-service';
    default:
      return undefined;
  }
}

/** An error of this package can be inside one of the library, and so can what the library looked at. */
function partsOf(error: unknown): {
  readonly own: ServiceSignInError | undefined;
  readonly detail: Readonly<Record<string, unknown>>;
} {
  let part = error;
  for (let depth = 0; part instanceof Error && depth < 5; depth += 1) {
    if (part instanceof ServiceSignInError) return { own: part, detail: {} };
    part = part.cause;
  }
  return { own: undefined, detail: typeof part === 'object' ? { ...part } : {} };
}

/** A code of Node or of the library. Those are fixed, so no text from outside gets through here. */
export function codeOf(error: unknown): string | undefined {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : undefined;
}
