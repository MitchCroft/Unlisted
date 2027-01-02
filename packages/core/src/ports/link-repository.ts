import type { NewAuditEntry } from '../audit/audit-entry.js';
import type { LinkPurpose } from '../auth/links/link-rules.js';
import type { AccountId } from '../ids.js';
import type { Account } from './account-repository.js';
import { DatabaseError, UNREADABLE_VALUE } from './database-error.js';

declare const brand: unique symbol;
/** Random, for lists and the audit trail. Nobody gets in with it. */
export type LinkId = string & { readonly [brand]: 'LinkId' };
export const asLinkId = (value: string): LinkId => value as LinkId;

/** A link as it is stored. Neither the token nor its hash is ever in here. */
export interface StoredLink {
  readonly id: LinkId;
  readonly purpose: LinkPurpose;
  /** Undefined when it is for somebody who has no account yet. */
  readonly accountId: AccountId | undefined;
  /** To write to. Only when it is for an address that no account has yet. */
  readonly email: string | undefined;
  /** Whoever uses it has read that mailbox. If not, somebody has passed it on by hand. */
  readonly isSentByMail: boolean;
  /** The admin who made it. Undefined when it was made in another way. */
  readonly madeBy: AccountId | undefined;
  readonly madeAt: Date;
  readonly endsAt: Date;
}

export interface NewLink extends StoredLink {
  /** From `TokenGenerator.hashOf`, never the token. */
  readonly tokenHash: string;
}

/** A link with what decides about it at this moment. */
export interface FoundLink {
  readonly link: StoredLink;
  /** The one that it is for. */
  readonly account: Account | undefined;
  /** Whether that one has a password. */
  readonly hasPassword: boolean;
  /** Whether whoever made it is an active admin. False when nobody is known to have made it. */
  readonly isMakerAdmin: boolean;
}

export interface FoundForNewLink extends Omit<FoundLink, 'link'> {
  /** Whether another account than that of the link has its address, however it is written. */
  readonly isAddressTaken: boolean;
}

/** One that cannot be read, so it does not work. Holds no stored value. */
export interface DamagedLink {
  /** To withdraw it. Undefined when that cannot be read either. */
  readonly id: LinkId | undefined;
  /** With its table: `account_link.purpose`. */
  readonly place: string;
}

export interface LinkList {
  /** The newest first. */
  readonly links: readonly FoundLink[];
  /** They hide no other. */
  readonly damaged: readonly DamagedLink[];
}

/** What using a link does, in the step that uses it up. */
export interface LinkStep<Change> {
  readonly change: Change;
  /** For the audit trail. */
  readonly entry: NewAuditEntry;
}

export type LinkUsed<Refusal> =
  | 'used'
  /** There is none with this token, or `decide` does not want it. Nothing was changed. */
  | 'over'
  /** The change could not be made, so nothing was changed, and the link is still there. */
  | { readonly refused: Refusal };

/** Which links go by themselves. */
export interface LinksOver {
  /** Those that ended at this time or before. */
  readonly endedBefore: Date;
  /** All that are for one of these. */
  readonly purposes: readonly LinkPurpose[];
}

/** A link is damaged, or it has a word that this version does not know. Holds no stored value. */
export class UnreadableLinkError extends DatabaseError {
  readonly code = UNREADABLE_VALUE;

  constructor(
    /** With its table: `account_link.purpose`. */
    readonly place: string,
  ) {
    super('A link cannot be read');
  }
}

/**
 * The links that work once. `add`, `use` and `withdraw` each do everything in one step, which takes turns with
 * every other change of accounts, whichever process makes it. So what was found in it is still true when the
 * change is made. An entry that `checkAuditEntry` refuses undoes the whole step.
 *
 * It decides nothing itself: the rules are in `Links`.
 *
 * Links also end in the steps of `AccountRepository` and `ServiceAccountRepository`. Those for an account go
 * when it is disabled, becomes an admin, or gets a new password or another address. Those that somebody made
 * as an admin go when they are disabled or lose that right.
 *
 * `Change` is what links can do, and `Refusal` why it could not be done. Whoever makes the repository says how
 * each change is made.
 */
export interface LinkRepository<Change, Refusal extends string> {
  /**
   * Adds the link unless `whyNot` gives a reason, and gives that reason. Earlier links for the same purpose
   * and the same account end in this step, or those for the same address when it is for no account.
   */
  add<Reason>(
    link: NewLink,
    entry: NewAuditEntry,
    whyNot: (found: FoundForNewLink) => Reason | undefined,
  ): Promise<Reason | undefined>;
  /** Changes nothing. Fails with an `UnreadableLinkError`. */
  find(tokenHash: string): Promise<FoundLink | undefined>;
  /**
   * Uses the link up and makes the change, or does neither. Of several at the same moment one gets through.
   * Calls `decide` once, in the step. Fails with an `UnreadableLinkError`.
   */
  use(
    tokenHash: string,
    decide: (found: FoundLink) => LinkStep<Change> | undefined,
  ): Promise<LinkUsed<Refusal>>;
  /**
   * Deletes one, also one that is over or damaged. Only for somebody who is an active admin in this step.
   * `entryOf` gets no purpose when that cannot be read.
   */
  withdraw(
    id: LinkId,
    by: AccountId,
    entryOf: (link: {
      readonly purpose: LinkPurpose | undefined;
      readonly accountId: AccountId | undefined;
    }) => NewAuditEntry,
  ): Promise<'withdrawn' | 'no-such-link' | 'not-allowed'>;
  list(): Promise<LinkList>;
  /**
   * Deletes them, and returns how many there were. Waits for nobody and writes nothing into the audit trail: no
   * link that it deletes lets anybody in, whatever else happens at that moment.
   */
  removeOver(over: LinksOver): Promise<number>;
}
