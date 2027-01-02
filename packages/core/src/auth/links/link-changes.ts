import type { AccountId } from '../../ids.js';
import type { NewLocalAccount } from '../../ports/account-repository.js';

/** Every change is about one account. So nobody can write down another one than the one that is changed. */
export interface ChangeOfAccountByLink {
  /** The one that is changed or added. */
  readonly accountId: AccountId;
}

/**
 * Adds an account with a password. It has no role, because a link never makes an admin: whoever makes the
 * change stores that of a user. It leaves each account that is there as it is.
 */
export interface AddAccountByLink
  extends ChangeOfAccountByLink, Omit<NewLocalAccount, 'id' | 'role'> {
  readonly kind: 'add-account';
}

/**
 * What a link does when it is used, in the same step that uses it up. Each part that brings a use adds what it
 * changes here, and why that can be refused. `packages/db/src/links` does not compile until both databases know
 * how to make the change.
 */
export type LinkChange = AddAccountByLink;
/** Why a change could not be made: somebody has the address by now, in whichever way they sign in. */
export type LinkRefusal = 'address-has-account';
