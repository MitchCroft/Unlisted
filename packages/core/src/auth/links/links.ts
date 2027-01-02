import type { Actor } from '../../access/authorise.js';
import { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { Account, WaysToSignIn } from '../../ports/account-repository.js';
import type { Clock } from '../../ports/clock.js';
import type { IdGenerator } from '../../ports/id-generator.js';
import {
  asLinkId,
  type DamagedLink,
  type LinkId,
  type LinkRepository,
  type StoredLink,
} from '../../ports/link-repository.js';
import type { Logger } from '../../ports/logger.js';
import type { Timers } from '../../ports/timers.js';
import type { TokenGenerator } from '../../ports/token-generator.js';
import type { LinkChange, LinkRefusal } from './link-changes.js';
import type { MayAsk } from './link-limits.js';
import type { LinkPurpose } from './link-rules.js';

/** An admin who makes a link. They see it only when they pass it on by hand. */
export interface ByAdmin {
  readonly admin: Actor;
  readonly sendsMail: boolean;
}

/** A link to make: for what, for whom, and who wants it. */
export type LinkToMake =
  | { readonly purpose: 'invitation'; readonly email: string; readonly by: ByAdmin }
  | {
      readonly purpose: 'new-password';
      readonly accountId: AccountId;
      /** Whoever asks for one by mail, or for the command, has to choose which account that is. */
      readonly by: ByAdmin | 'visitor' | 'command';
    }
  | {
      readonly purpose: 'first-password' | 'other-service';
      readonly accountId: AccountId;
      readonly by: ByAdmin;
    }
  | { readonly purpose: 'sign-up'; readonly email: string; readonly by: 'visitor' }
  | {
      readonly purpose: 'changed-address';
      readonly accountId: AccountId;
      /** The new one. */
      readonly email: string;
      readonly by: 'owner';
    };

export type NoLinkMade =
  /** Only an admin may do that. */
  | 'not-allowed'
  /** Nobody signs in with a password here. */
  | 'passwords-off'
  /** What was typed is no address. */
  | 'no-address'
  | 'address-has-account'
  | 'no-such-account'
  | 'account-not-active'
  /** Nobody vouches for the address of the account, so a mail there could let in somebody else. */
  | 'address-not-known';

export type MakeLinkResult =
  | {
      readonly ok: true;
      readonly id: LinkId;
      /** The whole address to open, with the token in it. Nobody can look it up again. */
      readonly link: Secret;
      readonly endsAt: Date;
    }
  | { readonly ok: false; readonly reason: NoLinkMade };

/** What a page may know about a link that works. */
export interface OpenLink {
  readonly purpose: LinkPurpose;
  /** The one that it is for. Undefined when it is for somebody who has none yet. */
  readonly account: Account | undefined;
  /** The address that it is for. Undefined when it is for an account as it is. */
  readonly email: string | undefined;
  /** Whoever has it has read the mailbox that it went to. */
  readonly isSentByMail: boolean;
  readonly endsAt: Date;
}

/** One answer for a link that was used, is over, was withdrawn or never was there. */
interface LinkOver {
  readonly ok: false;
  readonly reason: 'link-over';
}
interface Wait {
  readonly ok: false;
  readonly reason: 'wait';
  readonly seconds: number;
}
export type LookAtLinkResult = { readonly ok: true; readonly link: OpenLink } | LinkOver | Wait;
export type UseLinkResult<Refusal> =
  | { readonly ok: true; readonly accountId: AccountId }
  | LinkOver
  | Wait
  /** The change could not be made. Nothing was changed, and the link still works. */
  | { readonly ok: false; readonly reason: 'refused'; readonly why: Refusal };

export interface TypedToken {
  readonly token: Secret;
  /** The IP address of the visitor. */
  readonly from: string | undefined;
}

/** A link on the list for admins. */
export interface ListedLink extends StoredLink {
  /** False when it does not work any more, for whatever reason. */
  readonly isOpen: boolean;
}

export type ListLinksResult =
  | {
      readonly ok: true;
      readonly links: readonly ListedLink[];
      readonly damaged: readonly DamagedLink[];
    }
  | { readonly ok: false; readonly reason: 'not-allowed' };

export type WithdrawLinkResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'not-allowed' | 'no-such-link' };

export interface LinksParts<Change, Refusal extends string> {
  readonly repository: LinkRepository<Change, Refusal>;
  readonly tokens: TokenGenerator;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly timers: Pick<Timers, 'now'>;
  readonly logger: Logger;
  readonly ways: WaysToSignIn;
  /** From the settings. A link is never built from what a request says about the host. */
  readonly baseUrl: string;
}

const OVER: LinkOver = { ok: false, reason: 'link-over' };

/**
 * Links that work once. Each has a random token, and the database only a hash of it, so nobody gets in with a
 * copy of that. The token is given out once, in the result of `make`, and never again.
 *
 * Opening one changes nothing (`look`), because mail programs and virus checks open links by themselves. `use`
 * uses it up, in one step with what it does. It signs nobody in: only `Sessions` gives out sessions.
 *
 * Which ways a link ends is in docs/architecture/decisions/0037-links-that-work-once.md.
 */
export class Links<Change = LinkChange, Refusal extends string = LinkRefusal> {
  constructor(_parts: LinksParts<Change, Refusal>) {}

  mayAsk(_typed: string, _from: string | undefined): MayAsk {
    return { ok: true, sends: true };
  }

  make(asked: LinkToMake): Promise<MakeLinkResult> {
    const [id, link] = [asLinkId('not made'), new Secret(`/link#not-made-${asked.purpose}`)];
    return Promise.resolve({ ok: true, id, link, endsAt: new Date(0) });
  }

  look(_typed: TypedToken): Promise<LookAtLinkResult> {
    return Promise.resolve(OVER);
  }

  use(
    _typed: TypedToken & { readonly purpose: LinkPurpose },
    _changeOf: (link: OpenLink) => { readonly change: Change; readonly accountId: AccountId },
  ): Promise<UseLinkResult<Refusal>> {
    return Promise.resolve(OVER);
  }

  list(_by: Actor): Promise<ListLinksResult> {
    return Promise.resolve({ ok: true, links: [], damaged: [] });
  }

  withdraw(_by: Actor, _id: LinkId): Promise<WithdrawLinkResult> {
    return Promise.resolve({ ok: true });
  }

  removeOver(): Promise<number> {
    return Promise.resolve(-1);
  }
}
