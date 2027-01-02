import { LONGEST_NAME } from '../auth/new-login.js';
import type { LinkOnPage } from '../auth/links/shown-link.js';
import { route, type IsoTime } from './route.js';
import { object, text } from './shape.js';

/**
 * Links that an admin passes on, and what somebody does who opens one.
 *
 * What stands behind the # of a link lets somebody in, so it goes to the server only in the body of a request,
 * never in an address, and no answer but the one to whoever made the link has it.
 */

/** One that was made, for the admin. Without the link, which is shown only once. */
export interface ListedInvitationAnswer {
  readonly id: string;
  readonly email: string;
  readonly endsAt: IsoTime;
  /** False when it does not work, also when `endsAt` is still to come. */
  readonly isOpen: boolean;
}

export interface InvitationsAnswer {
  /** The newest first. Those that ran out are there for 7 days. */
  readonly invitations: readonly ListedInvitationAnswer[];
  /** Links that cannot be read, whatever they were for. They work for nobody. Without an `id`, one cannot be withdrawn. */
  readonly damaged: readonly { readonly id?: string | undefined }[];
  /** Whether people sign in with passwords. If not, there are no invitations, and none works. */
  readonly takesPasswords: boolean;
}

/** One that was just made, for the admin who passes it on. */
export interface NewLinkAnswer {
  readonly id: string;
  /** The whole address. Nobody gets it a second time. */
  readonly link: string;
  readonly endsAt: IsoTime;
}

/** What the page of a link has to say, and nothing else. Nothing about whoever made it. */
export type LinkLookedAt = LinkOnPage;

/**
 * Why somebody cannot do what a link is for. The ones with status 409 and 403. Too many tokens that do not work
 * are a `wait`.
 */
export type LinkRefusalAnswer =
  /** It was used, ran out, was withdrawn or never was there. Nobody is told which. */
  | { readonly reason: 'link-over'; readonly details: Readonly<Record<string, never>> }
  /** Nothing was changed: an account has this address, also one that signs in through the service. */
  | { readonly reason: 'address-has-account'; readonly details: Readonly<Record<string, never>> }
  /** The account is switched off, so it gets no link. Only an admin reads this. */
  | { readonly reason: 'account-not-active'; readonly details: Readonly<Record<string, never>> }
  /** It is the account of whoever asks, who changes the password with the old one. */
  | { readonly reason: 'own-account'; readonly details: Readonly<Record<string, never>> };

const url = '/api/admin/invitations';
/** What an app that is not changed gives out has 43 characters. The server does not look at a longer one. */
export const LONGEST_LINK_TOKEN = 200;
const token = text(LONGEST_LINK_TOKEN);

export const linkRoutes = {
  invitations: route<InvitationsAnswer>()({ method: 'GET', url, access: 'admin' }),
  /**
   * Ends an earlier one for the same address. Refused with `address-has-account` and `passwords-off`, and with a
   * problem of `email`.
   */
  invite: route<NewLinkAnswer>()({
    method: 'POST',
    url,
    access: 'admin',
    body: object({ email: text(254) }),
  }),
  /** 404 when it is gone already, for example because somebody has used it. */
  withdrawInvitation: route<undefined>()({
    method: 'POST',
    url: `${url}/:invitation/withdraw`,
    access: 'admin',
  }),
  /**
   * A link with which somebody chooses a new password for this account. Ends an earlier one for it. Refused with
   * `no-password` for an account that signs in only with the service, `account-not-active`, `own-account` and
   * `passwords-off`. `AccountAnswer.passwordLink` has the one that is open.
   */
  makePasswordLink: route<NewLinkAnswer>()({
    method: 'POST',
    url: '/api/admin/accounts/:account/password-link',
    access: 'admin',
  }),
  /** 404 when it is gone already, for example because somebody has used it. */
  withdrawPasswordLink: route<undefined>()({
    method: 'POST',
    url: '/api/admin/password-links/:link/withdraw',
    access: 'admin',
  }),
  /** Changes nothing. Refused with `link-over`, `passwords-off` and `wait`. */
  lookAtLink: route<LinkLookedAt>()({
    method: 'POST',
    url: '/api/links/look',
    access: 'public',
    body: object({ token }),
  }),
  /**
   * Makes the account, and signs nobody in: the page does that next, with the same words. Refused as the one
   * before, with `address-has-account`, and with problems of `displayName` and `password`.
   */
  acceptInvitation: route<undefined>()({
    method: 'POST',
    url: '/api/links/invitation',
    access: 'public',
    body: object({ token, displayName: text(LONGEST_NAME), password: text(256) }),
  }),
  /**
   * Sets the password, and ends every session of the account. Signs nobody in, as the one before. Refused with
   * `link-over`, `passwords-off` and `wait`, and with a problem of `password`.
   */
  usePasswordLink: route<undefined>()({
    method: 'POST',
    url: '/api/links/password',
    access: 'public',
    body: object({ token, password: text(256) }),
  }),
} as const;
