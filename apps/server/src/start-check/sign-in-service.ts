import {
  ServiceSignInError,
  problemCodeOfService,
  type ServiceAuthProvider,
  type ServiceSignInProblem,
} from '@unlisted/core';
import type { ServiceSettings } from '../config-sign-in.js';
import { RIGHT, problem, type Finding } from './finding.js';

const NO_REFRESH =
  'The service does not name offline_access among the scopes that it knows, so it gives Unlisted no refresh ' +
  'token. People can sign in. But a change of their groups there counts only when they sign in again, which ' +
  'they have to after 8 hours at most. Switch the scope offline_access on for Unlisted in the service.';

/**
 * Whether the sign-in service can be asked, and calls itself by the address in the settings. It cannot tell
 * whether the client id and the secret are right: the service looks at those only when somebody signs in.
 */
export async function lookAtService(
  service: Pick<ServiceAuthProvider, 'check'>,
  settings: Pick<ServiceSettings, 'connection'>,
): Promise<Finding> {
  try {
    const { givesRefreshTokens } = await service.check();
    return givesRefreshTokens ? RIGHT : problem('weaker', 'SIGNIN-14', NO_REFRESH);
  } catch (error) {
    if (!(error instanceof ServiceSignInError)) throw error;
    return problem('wrong', problemCodeOfService(error.problem), whatToDo(error, settings));
  }
}

const SAYS: Readonly<Partial<Record<ServiceSignInProblem, string>>> = {
  'address-not-allowed':
    'The name in OIDC_ISSUER, or one that the service gives, leads to an address in a private network. If ' +
    'the service runs in your own network, set OIDC_ALLOW_PRIVATE_ADDRESS to true and start Unlisted ' +
    'again. That counts only for the name in OIDC_ISSUER, so the service has to use that one everywhere.',
  'not-encrypted':
    'The address in OIDC_ISSUER begins with https, but the service names one that begins with http. ' +
    'Correct the address of the service in the service itself.',
  'no-answer':
    'The service at the address in OIDC_ISSUER did not answer within 10 seconds. Look whether it runs.',
};

function whatToDo(
  { problem: why, code, namedIssuer }: ServiceSignInError,
  { connection }: Pick<ServiceSettings, 'connection'>,
): string {
  if (why === 'another-issuer' && namedIssuer !== undefined && namedIssuer !== '') {
    return (
      `The service calls itself ${namedIssuer} and OIDC_ISSUER is ${connection.issuer} at the moment. ` +
      'Every letter counts, also a slash at the end. If it is the right service, write into OIDC_ISSUER ' +
      'what it calls itself, and start Unlisted again.'
    );
  }
  const because = code === undefined ? '' : ` (${code})`;
  if (why === 'not-reached') {
    return (
      `There is no connection to the address in OIDC_ISSUER${because}. Look whether the address is right, ` +
      'whether the service runs, and whether its certificate is one that Unlisted can verify.'
    );
  }
  return (
    SAYS[why] ??
    `Something answers at the address in OIDC_ISSUER, but not as a sign-in service does (${why}). Look ` +
      'whether the address is that of the service itself, and not of one of its pages.'
  );
}
