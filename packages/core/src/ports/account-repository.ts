import type { NewAuditEntry } from '../audit/audit-entry.js';
import type { AccountId } from '../ids.js';
import type { AccountRole } from './access-repository.js';
import type { SessionToAdd } from './session-repository.js';

/** Somebody can sign in only while their account is `active`. Any other word that is stored keeps them out. */
export type AccountStatus = 'active' | 'disabled';

/**
 * Who vouches that the mailbox with the address of an account belongs to its owner. `link`: they have opened a
 * link that went there. `admin`: an admin gave it to them by hand. `service`: the sign-in service says so.
 * `operator`: whoever runs the app. `nobody` is also for a word that the app does not know.
 */
export type AddressKnownBy = 'link' | 'admin' | 'service' | 'operator' | 'nobody';

export interface Account {
  readonly id: AccountId;
  readonly displayName: string;
  /** To write to, as it was typed. Not unique: it never says by itself whose account it is. */
  readonly email: string;
  /** With `nobody`, no link for the account goes to its address. It never goes back to that. */
  readonly addressKnownBy: AddressKnownBy;
  readonly role: AccountRole;
  readonly status: AccountStatus;
}

/** Somebody who signs in with a password. */
export interface NewLocalAccount extends Omit<Account, 'status'> {
  /** See `loginNameOf`. No two people who sign in with a password have the same one. */
  readonly loginName: string;
  /** From `PasswordHasher`, never the password. */
  readonly passwordHash: string;
}

export interface LocalLogin {
  readonly accountId: AccountId;
  readonly passwordHash: string;
}

/** An account whose password somebody has given a moment ago. */
export interface ProvenAccount {
  readonly accountId: AccountId;
  /** With which it was compared. When it is not that of the account any more, nothing is proven. */
  readonly passwordHash: string;
}

/** What somebody does who has given the password that they want to replace. */
export interface PasswordChange {
  readonly proven: ProvenAccount;
  readonly passwordHash: string;
  /** For the audit trail. */
  readonly entry: NewAuditEntry;
  /** Begins after all others have ended. */
  readonly session: SessionToAdd;
}

/**
 * With what people can sign in as the app is set up now. An admin counts as one who can sign in only if
 * they have one of these.
 */
export interface WaysToSignIn {
  readonly password: boolean;
  /** The issuer of the sign-in service. Undefined when none is set up. */
  readonly service: string | undefined;
}

/** The admins from the sign-in service who were there when a code for the first admin was made. */
export interface AdminsBefore {
  /** The issuer of the service. */
  readonly service: string;
  readonly admins: readonly AccountId[];
}

/** An account, and with what somebody can sign in to it. */
export interface AccountWithLogins {
  readonly account: Account;
  readonly hasPassword: boolean;
  /** The issuers of the sign-in services that it is connected with. */
  readonly services: readonly string[];
}

export type AccountAdded =
  | 'added'
  /** Nothing was added: somebody signs in with this address already. */
  | 'login-name-taken'
  /** Nothing was added: an account without a password has this address, so it came from the service. */
  | 'address-has-account'
  /** Nothing was added, because there is an admin. Only from `addFirstAdmin`. */
  | 'has-admin';

export type AccountChanged =
  | 'changed'
  /** It was like that before, so nothing was done or written down. */
  | 'unchanged'
  | 'no-such-account'
  /** Nothing was changed: nobody could manage the app any more. */
  | 'last-admin'
  /** Nothing was changed: whoever asked is no active admin any more. */
  | 'not-allowed'
  /** Nothing was changed: the sign-in service says whether this one is an admin. Only from `setRole`. */
  | 'service-decides';

/**
 * Accounts and the passwords of those who have one. A change and its entry in the audit trail are one step,
 * so there is never one without the other. The time of both comes from the app's clock. An entry that
 * `checkAuditEntry` refuses undoes the change as well.
 *
 * It does not check who may do something: that is for `Accounts`. Only `setRole`, `disable` and `enable` look
 * once more, in their step, whether the account in the entry is an active admin at that moment. So of two admins
 * who take the right from each other, the second one has none left to do it with. An entry without an account is
 * from the app itself, and nobody has to have a right for it.
 */
export interface AccountRepository {
  find(accountId: AccountId): Promise<Account | undefined>;
  /** Fails with a `DatabaseError` that names the place when the login of this address is damaged. */
  findLogin(loginName: string): Promise<LocalLogin | undefined>;

  hasPassword(accountId: AccountId): Promise<boolean>;

  /** All accounts, in no order, as they were at one moment. */
  all(): Promise<readonly AccountWithLogins[]>;

  /**
   * Looks at the addresses of all accounts, in `loginNameOf`'s form, also of those that are disabled. Of two
   * at the same moment one gets through, also when the other one comes from the service.
   */
  addLocal(account: NewLocalAccount, entry: NewAuditEntry): Promise<AccountAdded>;
  /** Whether there is an active admin, also one who has no way to sign in at the moment. */
  hasAdmin(): Promise<boolean>;
  /** Whether there is an active admin with a password. */
  hasLocalAdmin(): Promise<boolean>;
  /** The active admins who can sign in through the service with this issuer. */
  adminsFrom(service: string): Promise<readonly AccountId[]>;
  /** How many active accounts have none of these ways to sign in. */
  countWithoutWay(ways: WaysToSignIn): Promise<number>;
  /**
   * How many active accounts belong to another sign-in service than the one with this issuer, and not to
   * this one.
   */
  countOfOtherServices(service: string): Promise<number>;
  /**
   * The same as `addLocal`, only while `hasLocalAdmin` says no, and while `adminsFrom` gives nobody who was
   * not there `before`. Without that one, admins from a service do not matter. Of several at once, one gets
   * through, also when the other one comes from the service. With `evenIfSecond`, never `address-has-account`.
   */
  addFirstAdmin(
    account: NewLocalAccount,
    entry: NewAuditEntry,
    before?: AdminsBefore,
    evenIfSecond?: boolean,
  ): Promise<AccountAdded>;

  /**
   * Refuses to take the right from the last admin who can sign in, also when two are asked for at the same
   * moment, by two processes too. The new role counts at once in all sessions. `deciding` is the issuer of the
   * service whose group says who is an admin. Nobody changes that here for an account that is connected with it.
   * As in the next ones, the links that `LinkRepository` names end in the same step.
   */
  setRole(
    accountId: AccountId,
    role: AccountRole,
    ways: WaysToSignIn,
    entry: NewAuditEntry,
    deciding?: string,
  ): Promise<AccountChanged>;
  /**
   * Refuses the last admin like `setRole`, and ends all sessions of the account. The jobs that it asked for and
   * that wait end as `not-allowed`, as they do when their turn comes for somebody who may not manage the person.
   * One that was taken up before goes on, and what others asked for about the same people stays.
   */
  disable(accountId: AccountId, ways: WaysToSignIn, entry: NewAuditEntry): Promise<AccountChanged>;
  /**
   * Also when the status is damaged, which keeps people out like a disabled one. Nothing that the account asked
   * for before starts now: what still waits ends like in `disable`.
   */
  enable(accountId: AccountId, entry: NewAuditEntry): Promise<AccountChanged>;
  /**
   * Replaces the password of an account that has one, and ends all its sessions. A sign-in with the old
   * password that is still going on gets none. False when the account has no password.
   */
  setPassword(accountId: AccountId, passwordHash: string, entry: NewAuditEntry): Promise<boolean>;
  /**
   * The same for somebody who has given the old password, and one new session begins in this step. False, and
   * nothing is changed, when the account is not active or the old password is not its password any more. So
   * of two changes at the same moment, one counts.
   */
  changePassword(change: PasswordChange): Promise<boolean>;
}
