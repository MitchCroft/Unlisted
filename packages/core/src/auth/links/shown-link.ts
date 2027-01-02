import type { Secret } from '../../credentials/secret.js';
import type { WaysToSignIn } from '../../ports/account-repository.js';
import { TooManyPasswordsError, type PasswordHasher } from '../../ports/password-hasher.js';
import { SECONDS_WHEN_BUSY } from '../password-check.js';
import type { Links, TypedToken } from './links.js';

/** What every page of a link and every use of one have in common. */

/** What somebody with a working link may know, and nothing else. Nothing about whoever made it. */
export type LinkOnPage =
  /** The address that the new account will have. */
  | { readonly purpose: 'invitation'; readonly email: string }
  /** Whose password it changes. */
  | { readonly purpose: 'new-password'; readonly displayName: string; readonly email: string };

export interface ToWait {
  readonly ok: false;
  readonly reason: 'wait';
  readonly seconds: number;
}
/** `link-over` is one answer for a link that was used, is over, was withdrawn or never was there. */
export type DeadLink =
  { readonly ok: false; readonly reason: 'link-over' | 'passwords-off' } | ToWait;
export type LinkToShow<Shown extends LinkOnPage = LinkOnPage> =
  { readonly ok: true; readonly link: Shown } | DeadLink;

export interface ShowsLinks {
  readonly links: Pick<Links, 'look'>;
  readonly ways: WaysToSignIn;
}

const OVER = { ok: false, reason: 'link-over' } as const;

/**
 * Changes nothing. While nobody signs in with a password, it says so before it looks at the token. A link for
 * something that no page can do yet gives the same answer as one that is over.
 */
export async function showLink(
  { links, ways }: ShowsLinks,
  typed: TypedToken,
): Promise<LinkToShow> {
  if (!ways.password) return { ok: false, reason: 'passwords-off' };
  const looked = await links.look(typed);
  if (!looked.ok) return looked;
  const { purpose, email, account } = looked.link;
  if (purpose === 'invitation' && email !== undefined) {
    return { ok: true, link: { purpose, email } };
  }
  if (purpose === 'new-password' && account !== undefined) {
    const { displayName, email: address } = account;
    return { ok: true, link: { purpose, displayName, email: address } };
  }
  return OVER;
}

/** The same for a use that is only for links of this kind. Any other one is over for it. */
export async function showLinkFor<Purpose extends LinkOnPage['purpose']>(
  parts: ShowsLinks,
  purpose: Purpose,
  typed: TypedToken,
): Promise<LinkToShow<Extract<LinkOnPage, { readonly purpose: Purpose }>>> {
  const shown = await showLink(parts, typed);
  if (!shown.ok) return shown;
  return isFor(shown.link, purpose) ? { ok: true, link: shown.link } : OVER;
}

const isFor = <Purpose extends LinkOnPage['purpose']>(
  link: LinkOnPage,
  purpose: Purpose,
): link is Extract<LinkOnPage, { readonly purpose: Purpose }> => link.purpose === purpose;

/** Call it only after the link was looked at, so that nobody without one makes the app work on a password. */
export async function hashOrWait(
  hasher: PasswordHasher,
  password: Secret,
): Promise<string | ToWait> {
  try {
    return await hasher.hash(password);
  } catch (error) {
    if (!(error instanceof TooManyPasswordsError)) throw error;
    return { ok: false, reason: 'wait', seconds: SECONDS_WHEN_BUSY };
  }
}
