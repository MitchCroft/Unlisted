import type { Actor } from '../../access/authorise.js';
import type { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { LinkId } from '../../ports/link-repository.js';
import type { PasswordHasher } from '../../ports/password-hasher.js';
import { passwordProblems, type AccountProblem } from '../new-login.js';
import type { Links, MakeLinkResult, TypedToken, WithdrawLinkResult } from './links.js';
import { hashOrWait, showLinkFor, type DeadLink, type ShowsLinks } from './shown-link.js';

export type MakePasswordLinkResult =
  | Extract<MakeLinkResult, { readonly ok: true }>
  | {
      readonly ok: false;
      readonly reason:
        | 'not-allowed'
        | 'passwords-off'
        | 'no-such-account'
        | 'account-not-active'
        /** It signs in only with the service. */
        | 'no-password'
        /** It is that of whoever asks. They change their password with the old one. */
        | 'own-account';
    };

/** What somebody types who has such a link. */
export interface ChoosePassword extends TypedToken {
  readonly password: Secret;
}

export type ChoosePasswordResult =
  | { readonly ok: true; readonly accountId: AccountId }
  | {
      readonly ok: false;
      readonly reason: 'invalid';
      readonly problems: readonly AccountProblem[];
    }
  | DeadLink;

/** One that works at this moment, for the list of accounts. */
export interface OpenPasswordLink {
  readonly id: LinkId;
  readonly endsAt: Date;
}

export type OpenPasswordLinksResult =
  | { readonly ok: true; readonly of: ReadonlyMap<AccountId, OpenPasswordLink> }
  | { readonly ok: false; readonly reason: 'not-allowed' };

export interface PasswordLinksParts extends ShowsLinks {
  readonly links: Pick<Links, 'make' | 'look' | 'use' | 'list' | 'withdraw'>;
  readonly hasher: PasswordHasher;
}

/**
 * An admin helps somebody who does not know their password any more, with a link that they pass on by hand.
 * Whoever has the link chooses a new password for that account. So they get into it, with everything in it, and
 * that can be the admin too. It cannot happen unnoticed: the old password stops working and every session of
 * the account ends. The audit trail has who made the link.
 *
 * It changes nothing else of the account, and signs nobody in.
 */
export class PasswordLinks {
  constructor(private readonly parts: PasswordLinksParts) {}

  /**
   * The link is in the answer, and nobody can look it up again. It ends an earlier one for this account. It is
   * also for other admins, and never for whoever asks: otherwise a browser that somebody has left open would be
   * enough to keep them out of their own account.
   */
  async make(admin: Actor, accountId: AccountId): Promise<MakePasswordLinkResult> {
    if (admin.role === 'admin' && admin.accountId === accountId) {
      return { ok: false, reason: 'own-account' };
    }
    const by = { admin, sendsMail: false };
    const made = await this.parts.links.make({ purpose: 'new-password', accountId, by });
    if (made.ok) return made;
    const { reason } = made;
    switch (reason) {
      case 'no-address':
      case 'address-has-account':
      case 'address-not-known':
        throw new Error('This link is for no address, and goes to none');
      case 'no-admin':
        throw new Error('Only the command asks for that, and an admin makes this link');
      default:
        return { ok: false, reason };
    }
  }

  /** Those that work now, by their account. There is never more than one for an account. */
  async open(by: Actor): Promise<OpenPasswordLinksResult> {
    const listed = await this.parts.links.list(by);
    if (!listed.ok) return listed;
    const of = new Map<AccountId, OpenPasswordLink>();
    for (const { id, purpose, accountId, endsAt, isOpen } of listed.links) {
      if (purpose === 'new-password' && accountId !== undefined && isOpen) {
        of.set(accountId, { id, endsAt });
      }
    }
    return { ok: true, of };
  }

  withdraw(by: Actor, id: LinkId): Promise<WithdrawLinkResult> {
    return this.parts.links.withdraw(by, id);
  }

  async choose({ password, ...typed }: ChoosePassword): Promise<ChoosePasswordResult> {
    const { links, hasher } = this.parts;
    // First the link, as for every use of one.
    const shown = await showLinkFor(this.parts, 'new-password', typed);
    if (!shown.ok) return shown;
    const problems = passwordProblems(password);
    if (problems.length > 0) return { ok: false, reason: 'invalid', problems };
    const passwordHash = await hashOrWait(hasher, password);
    if (typeof passwordHash !== 'string') return passwordHash;
    const used = await links.use({ ...typed, purpose: 'new-password' }, ({ account }) => {
      if (account === undefined) throw new Error('This link is for an account');
      return { kind: 'set-password', accountId: account.id, passwordHash };
    });
    if (used.ok || used.reason !== 'refused') return used;
    // The account has no password any more. That is nobody's business but that of an admin.
    return { ok: false, reason: 'link-over' };
  }
}
