import type { ListedAccount } from '../auth/accounts.js';
import { route, type IsoTime } from './route.js';
import { object, oneOf } from './shape.js';

/** One account, for an admin. Whom it looks after is not said, and not how many they are. */
export interface AccountAnswer extends Omit<ListedAccount, 'id'> {
  readonly id: string;
  /** The link for a new password that is open now. Without the link itself, which is shown only once. */
  readonly passwordLink?: { readonly id: string; readonly endsAt: IsoTime } | undefined;
}

export interface AccountsAnswer {
  /** The one who asks is among them. In no order. */
  readonly accounts: readonly AccountAnswer[];
  /** Whether people sign in with passwords. */
  readonly takesPasswords: boolean;
  /** The sign-in service that is set up. `adminGroup` is there if one of its groups says who is an admin. */
  readonly service?:
    { readonly name?: string | undefined; readonly adminGroup?: string | undefined } | undefined;
}

const url = '/api/admin/accounts';

/**
 * The page "Accounts". Everybody but an admin gets a 403, also somebody who was one when they pressed the
 * button and is none any more. An account that is not there is a 404.
 */
export const accountRoutes = {
  accounts: route<AccountsAnswer>()({ method: 'GET', url, access: 'admin' }),
  /** Signs it out everywhere. Refused for the last admin: `last-admin`. */
  disableAccount: route<undefined>()({
    method: 'POST',
    url: `${url}/:account/disable`,
    access: 'admin',
  }),
  enableAccount: route<undefined>()({
    method: 'POST',
    url: `${url}/:account/enable`,
    access: 'admin',
  }),
  /** Refused with `last-admin`, and with `service-decides`. */
  setRole: route<undefined>()({
    method: 'POST',
    url: `${url}/:account/role`,
    access: 'admin',
    body: object({ role: oneOf('user', 'admin') }),
  }),
} as const;
