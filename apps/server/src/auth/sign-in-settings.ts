import { REFRESH_SCOPE, checkSettings, fieldsFor } from '@unlisted/auth-oidc';
import type { SignInSettingsAnswer } from '@unlisted/core';
import type { AppConfig } from '../config.js';

/** What the operator has set, for an admin to compare with the service. It never has the client secret. */
export function describeSignIn(
  { service, waysToSignIn }: Pick<AppConfig, 'service' | 'waysToSignIn'>,
  accountsOfOthers: number,
): SignInSettingsAnswer {
  const takesPasswords = waysToSignIn.password;
  if (service === undefined) return { takesPasswords };
  const { name, connection, rules, allowsPrivateAddress, askAgainAfterMs } = service;
  const { issuer, clientId, claims, redirectUri, signedOutUri, scope } = checkSettings(connection);
  return {
    takesPasswords,
    service: {
      accountsOfOthers,
      name,
      address: issuer,
      clientId,
      returnAddress: redirectUri.href,
      signedOutAddress: signedOutUri.href,
      // That one is asked for by itself, unless the service says that it does not know it.
      scopes: [...new Set([...scope.split(' '), REFRESH_SCOPE])],
      fields: fieldsFor(claims),
      adminGroup: rules.adminGroup,
      userGroup: rules.userGroup,
      makesAccounts: rules.automaticAccounts || !takesPasswords,
      allowedDomains: rules.allowedDomains,
      allowsHttp: connection.allowHttp === true,
      allowsPrivateAddress,
      askAgainMinutes: askAgainAfterMs / 60_000,
    },
  };
}
