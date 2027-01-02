import type { Actor } from '../../access/authorise.js';
import type { Secret } from '../../credentials/secret.js';
import { asAccountId, type AccountId } from '../../ids.js';
import type { IdGenerator } from '../../ports/id-generator.js';
import type { LinkId } from '../../ports/link-repository.js';
import type { Logger } from '../../ports/logger.js';
import type { PasswordHasher } from '../../ports/password-hasher.js';
import type { Timers } from '../../ports/timers.js';
import { accountProblem, checkNewLogin, type AccountProblem } from '../new-login.js';
import { OnceAnHour } from '../once-an-hour.js';
import type { Links, MakeLinkResult, TypedToken, WithdrawLinkResult } from './links.js';
import { hashOrWait, showLinkFor, type DeadLink, type ShowsLinks } from './shown-link.js';

/** What somebody types who was invited. Nobody asks them for the address, because the link has it. */
export interface AcceptInvitation extends TypedToken {
  readonly displayName: string;
  readonly password: Secret;
}

interface Invalid {
  readonly ok: false;
  readonly reason: 'invalid';
  readonly problems: readonly AccountProblem[];
}
export type AcceptInvitationResult =
  | { readonly ok: true; readonly accountId: AccountId }
  | Invalid
  | DeadLink
  /** An account got the address in between. Nothing was changed, and the link still works. */
  | { readonly ok: false; readonly reason: 'address-has-account' };

export type InviteResult =
  | Extract<MakeLinkResult, { readonly ok: true }>
  | Invalid
  | {
      readonly ok: false;
      readonly reason: 'not-allowed' | 'passwords-off' | 'address-has-account';
    };

export interface ListedInvitation {
  readonly id: LinkId;
  readonly email: string;
  readonly endsAt: Date;
  /** False when it does not work any more, for whatever reason. */
  readonly isOpen: boolean;
}

export type ListInvitationsResult =
  | {
      readonly ok: true;
      /** The newest first. */
      readonly invitations: readonly ListedInvitation[];
      /** Links that cannot be read. So nobody knows whether they are invitations. They work for nobody. */
      readonly damaged: readonly { readonly id: LinkId | undefined }[];
    }
  | { readonly ok: false; readonly reason: 'not-allowed' };

export interface InvitationsParts extends ShowsLinks {
  readonly links: Pick<Links, 'make' | 'look' | 'use' | 'list' | 'withdraw'>;
  readonly hasher: PasswordHasher;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  readonly timers: Pick<Timers, 'now'>;
}

/**
 * An admin asks somebody in, with a link that they pass on by hand. Whoever has the link chooses a name and a
 * password, and has an account with the address of the link then.
 *
 * It never makes an admin, never touches an account that is there, and signs nobody in. While nobody signs in
 * with a password there are none, and those that were made before are refused too.
 */
export class Invitations {
  private readonly addressTaken: OnceAnHour;

  constructor(private readonly parts: InvitationsParts) {
    this.addressTaken = new OnceAnHour(parts.timers);
  }

  /** The link is in the answer, and nobody can look it up again. It ends an earlier one for this address. */
  async make(admin: Actor, email: string): Promise<InviteResult> {
    const by = { admin, sendsMail: false };
    const made = await this.parts.links.make({ purpose: 'invitation', email, by });
    if (made.ok) return made;
    const { reason } = made;
    switch (reason) {
      case 'no-address':
        return { ok: false, reason: 'invalid', problems: [accountProblem('email', 'noAddress')] };
      case 'not-allowed':
      case 'passwords-off':
      case 'address-has-account':
        return { ok: false, reason };
      default:
        throw new Error('An invitation is for no account');
    }
  }

  async list(by: Actor): Promise<ListInvitationsResult> {
    const listed = await this.parts.links.list(by);
    if (!listed.ok) return listed;
    return {
      ok: true,
      invitations: listed.links.flatMap(({ id, purpose, email, endsAt, isOpen }) =>
        purpose === 'invitation' && email !== undefined ? [{ id, email, endsAt, isOpen }] : [],
      ),
      damaged: listed.damaged.map(({ id }) => ({ id })),
    };
  }

  /** Also for a link that cannot be read, which can have been for something else. */
  withdraw(by: Actor, id: LinkId): Promise<WithdrawLinkResult> {
    return this.parts.links.withdraw(by, id);
  }

  async accept({
    displayName,
    password,
    ...typed
  }: AcceptInvitation): Promise<AcceptInvitationResult> {
    const { links, hasher, ids, logger } = this.parts;
    // First the link, so that nobody without one learns anything, or makes the app work on a password.
    const shown = await showLinkFor(this.parts, 'invitation', typed);
    if (!shown.ok) return shown;
    const checked = checkNewLogin({ displayName, password, email: shown.link.email });
    if (!checked.ok) return { ok: false, reason: 'invalid', problems: checked.problems };
    const passwordHash = await hashOrWait(hasher, password);
    if (typeof passwordHash !== 'string') return passwordHash;
    const { loginName, email, displayName: name } = checked;
    const accountId = asAccountId(ids.newId());
    const used = await links.use({ ...typed, purpose: 'invitation' }, ({ isSentByMail }) => ({
      ...{ kind: 'add-account', accountId, displayName: name, email, loginName, passwordHash },
      // Whoever has one that was passed on by hand has shown nothing about the address. An admin vouches for it.
      addressKnownBy: isSentByMail ? 'link' : 'admin',
    }));
    if (used.ok || used.reason !== 'refused') return used;
    if (used.why !== 'address-has-account') throw new Error('An invitation replaces no password');
    this.addressTaken.run(() => {
      logger.info(
        'An invitation made no account: one with its address is there already. Nothing was changed. ' +
          'This is logged once an hour at most',
      );
    });
    return { ok: false, reason: used.why };
  }
}
