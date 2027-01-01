import type { ExternalIdentity } from '../../ports/auth-provider.js';
import { loginNameOf } from '../login-name.js';

/** Who gets in through the sign-in service. Whoever runs the app sets it, and nobody can change it there. */
export interface ServiceRules {
  /** Whoever is in it is an admin, and nobody else from the service. Without it, admins are made in the app. */
  readonly adminGroup?: string | undefined;
  /**
   * Whoever is in it may use the app, and so may admins. Without it, everybody whom the service signs in
   * may.
   */
  readonly userGroup?: string | undefined;
  /**
   * Whether somebody gets an account by signing in. While nobody signs in with a password, they always do.
   * While there is no admin, somebody of `adminGroup` does too.
   */
  readonly automaticAccounts: boolean;
  /**
   * New accounts are made only for addresses at these domains that the service vouches for. Exactly these:
   * `example.org` does not stand for `mail.example.org`. Without the list, any address will do.
   */
  readonly allowedDomains?: readonly string[] | undefined;
}

/** A setting that nobody can have meant. Without this, it could let in more people than it seems to. */
export class ServiceRulesError extends Error {
  override readonly name = 'ServiceRulesError';

  constructor(
    readonly setting: keyof ServiceRules,
    /** Fixed words, without the value. */
    readonly reason: string,
  ) {
    super(`${setting}: ${reason}`);
  }
}

/** The rules in the form in which they are compared. */
export function checkServiceRules(rules: ServiceRules): ServiceRules {
  for (const setting of ['adminGroup', 'userGroup'] as const) {
    // The list of somebody's groups can have an empty text in it.
    if (rules[setting]?.trim() === '') throw new ServiceRulesError(setting, 'is empty');
  }
  // Whoever writes down a list wants to keep others out.
  if (rules.allowedDomains?.length === 0) throw new ServiceRulesError('allowedDomains', 'is empty');
  return { ...rules, allowedDomains: rules.allowedDomains?.map(domain) };
}

function domain(written: string): string {
  const address = loginNameOf(`name@${written}`);
  // A star would look as if it stood for something.
  if (address === undefined || written.includes('*')) {
    throw new ServiceRulesError(
      'allowedDomains',
      'has something that is no domain, such as example.org',
    );
  }
  return domainOf(address);
}

/** Of an address in the form of `loginNameOf`. */
export const domainOf = (loginName: string): string => loginName.split('@')[1] ?? '';

export interface Access {
  readonly mayEnter: boolean;
  /** Undefined when the service does not decide about it. */
  readonly isAdmin: boolean | undefined;
}

/** What the groups say. Undefined when one is set, and the answer of the service does not name any. */
export function accessOf(
  groups: ExternalIdentity['groups'],
  { adminGroup, userGroup }: ServiceRules,
): Access | undefined {
  if (adminGroup === undefined && userGroup === undefined) {
    return { mayEnter: true, isAdmin: undefined };
  }
  if (groups === undefined) return undefined;
  const isAdmin = adminGroup === undefined ? undefined : groups.includes(adminGroup);
  const mayEnter = isAdmin === true || userGroup === undefined || groups.includes(userGroup);
  return { mayEnter, isAdmin };
}
