import type { NewAuditEntry } from '../audit/audit-entry.js';
import type { AccountRole } from './access-repository.js';
import type { Account, WaysToSignIn } from './account-repository.js';
import type { SessionToAdd } from './session-repository.js';

/** An address as the sign-in service gives it. */
export interface ServiceAddress {
  /** To write to. `loginNameOf` has taken it for an address. */
  readonly email: string;
  /** Whether the service vouches for it. If not, it gives nobody anything (#455). */
  readonly isVerified: boolean;
}

/** Somebody who comes back from the sign-in service. */
export interface ServicePerson {
  /** Exactly as it stands in the settings. Together with `subject` it says who it is, letter by letter. */
  readonly issuer: string;
  readonly subject: string;
  /** Their address in the form of `loginNameOf`, to look for others who have it. */
  readonly loginName: string;
}

/** The account that somebody has already. */
export interface KnownServiceAccount {
  readonly account: Account;
  /** What the service said the last time, as far as it was taken over. */
  readonly address: ServiceAddress;
  readonly hasPassword: boolean;
  /** Whether nobody else is left who is an admin and can sign in, see `AccountRepository.setRole`. */
  readonly isLastAdmin: boolean;
}

export interface FoundForService {
  readonly known: KnownServiceAccount | undefined;
  /** Whether another account than `known` has this address, however it is written. */
  readonly isAddressTaken: boolean;
  /** As `AccountRepository.hasAdmin`. */
  readonly hasAdmin: boolean;
}

export interface NewServiceAccount extends Pick<Account, 'id' | 'displayName' | 'role'> {
  readonly identityId: string;
  /** Becomes that of the account as well. */
  readonly address: ServiceAddress;
}

/** What to do about somebody from the service. What is left out stays as it is. */
export interface ServiceSignInStep<Answer> {
  readonly answer: Answer;
  /** Makes an account. Only for somebody who has none. */
  readonly add?: NewServiceAccount | undefined;
  /** All others are for the account that is known. */
  readonly role?: AccountRole | undefined;
  /** The address of the account itself. */
  readonly email?: string | undefined;
  /** What the service says about the address. */
  readonly address?: ServiceAddress | undefined;
  readonly endsSessions?: boolean | undefined;
  /** For the audit trail. One that `checkAuditEntry` refuses undoes everything. */
  readonly entries?: readonly NewAuditEntry[] | undefined;
  /**
   * Begins with the other changes, or not at all. Only for the account of this person, and only when it is
   * active: nobody looks at that again. Others of the account end as with `SessionRepository.add`.
   */
  readonly session?: SessionToAdd | undefined;
}

/** The accounts of those who come through the sign-in service. The time comes from the app's clock. */
export interface ServiceAccountRepository {
  /**
   * Looks for the account, asks `decide` once, and does what it says, all in one step. The step takes turns
   * with every other change of accounts, whichever process makes it, so what was found is still true when
   * the changes are made. Nothing is changed if `decide` or anything else throws.
   *
   * It decides nothing itself: the rules are in `ServiceAccounts`.
   */
  signIn<Answer>(
    person: ServicePerson,
    ways: WaysToSignIn,
    decide: (found: FoundForService) => ServiceSignInStep<Answer>,
  ): Promise<Answer>;
}
