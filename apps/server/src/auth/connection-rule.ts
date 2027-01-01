import type { ConnectionRule } from '@unlisted/auth-oidc';
import { isPublicAddress } from '@unlisted/core';
import type { ServiceSettings } from '../config-sign-in.js';

/**
 * Where the app may connect to for a sign-in. The service itself names the addresses, such as the one of its
 * keys, so one that is hostile or has been taken over could send the app to any machine in its network. With
 * the switch of the operator, only the host in the settings may be at a private address.
 */
export function connectionRule({
  issuer,
  allowsPrivateAddress,
}: Pick<ServiceSettings['connection'], 'issuer'> &
  Pick<ServiceSettings, 'allowsPrivateAddress'>): ConnectionRule {
  // In the form in which the rule gets it: small letters, and no brackets around an IPv6 address.
  const ofService = new URL(issuer).hostname.replace(/^\[(.*)\]$/, '$1');
  return ({ host, address }) =>
    isPublicAddress(address) || (allowsPrivateAddress && host === ofService);
}
