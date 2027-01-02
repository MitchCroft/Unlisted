import type { AccountId, Actor, LinkPurpose, LinkToMake } from '@unlisted/core';

/** For whom the links of a test are. */
export interface ForWhom {
  readonly admin: Actor;
  /** An active account, not that of the admin. */
  readonly accountId: AccountId;
  /** One that no account has. */
  readonly email: string;
  /** For those from an admin. */
  readonly sendsMail?: boolean;
}

/**
 * One link for each purpose, in the way in which it is made most often, so that a test runs over all of them. A
 * new purpose does not compile until it stands here.
 */
export const linksToMake = ({
  admin,
  accountId,
  email,
  sendsMail = false,
}: ForWhom): { readonly [Purpose in LinkPurpose]: LinkToMake & { readonly purpose: Purpose } } => {
  const by = { admin, sendsMail };
  return {
    invitation: { purpose: 'invitation', email, by },
    'new-password': { purpose: 'new-password', accountId, by },
    'first-password': { purpose: 'first-password', accountId, by },
    'other-service': { purpose: 'other-service', accountId, by },
    'sign-up': { purpose: 'sign-up', email, by: 'visitor' },
    'changed-address': { purpose: 'changed-address', accountId, email, by: 'owner' },
  };
};
