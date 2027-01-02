import type { Actor } from '../access/authorise.js';
import { asAuditEntryId, type AuditEntryId } from '../audit/audit-entry.js';
import type { Secret } from '../credentials/secret.js';
import { asAccountId, type AccountId } from '../ids.js';
import type { AccountRole } from '../ports/access-repository.js';
import type {
  Account,
  AccountChanged,
  AccountRepository,
  AccountWithLogins,
  AdminsBefore,
  WaysToSignIn,
} from '../ports/account-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { PasswordHasher } from '../ports/password-hasher.js';
import {
  accountProblem,
  checkNewLogin,
  passwordProblems,
  type AccountProblem,
  type NewLogin,
} from './new-login.js';

interface Invalid {
  readonly ok: false;
  readonly reason: 'invalid';
  readonly problems: readonly AccountProblem[];
}
/** Only an admin may do that. */
interface NotAllowed {
  readonly ok: false;
  readonly reason: 'not-allowed';
}

export type AddAccountResult =
  | { readonly ok: true; readonly accountId: AccountId }
  | Invalid
  | NotAllowed
  /** Only from `addFirstAdmin`. */
  | { readonly ok: false; readonly reason: 'has-admin' }
  /** Only from `addFirstAdmin`: an account from the service has this address. */
  | { readonly ok: false; readonly reason: 'will-be-second-account' };

export type ChangeAccountResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: Exclude<AccountChanged, 'changed' | 'unchanged'> };

/**
 * One of all accounts, as an admin sees it. It says nothing about the people of the account, and not how the app
 * knows the address.
 */
export interface ListedAccount extends Omit<Account, 'addressKnownBy'> {
  /**
   * All that it has, also a password while signing in with one is off. `service` is the one that is set up now,
   * and `another-service` one that is not, which lets nobody in.
   */
  readonly signsInWith: readonly ('password' | 'service' | 'another-service')[];
  /** As the app is set up now. */
  readonly canSignIn: boolean;
  /** Nobody else could manage the app, so this one stays an admin and active. */
  readonly isLastAdmin: boolean;
  /** Whether the group of the service says if this one is an admin. */
  readonly serviceDecides: boolean;
}

export interface AccountsParts {
  readonly repository: AccountRepository;
  readonly hasher: PasswordHasher;
  readonly ids: IdGenerator;
  readonly ways: WaysToSignIn;
  /** The issuer of the sign-in service, if one of its groups says who is an admin. Undefined if none does. */
  readonly deciding: string | undefined;
}

const NOT_ALLOWED: NotAllowed = { ok: false, reason: 'not-allowed' };
const invalid = (problems: readonly AccountProblem[]): Invalid => ({
  ok: false,
  reason: 'invalid',
  problems,
});

/**
 * The accounts of the app: who has one, who is an admin, and their passwords. Each change is in the audit
 * trail, with who made it, and never with a name, an address or anything about the password.
 *
 * Being an admin says nothing about the people whose data is removed: only `AccessService` decides who may
 * see those, and no change here touches them.
 */
export class Accounts {
  constructor(private readonly parts: AccountsParts) {}

  /** For somebody who is signed in, to show them their own account. It does not check who asks. */
  find(accountId: AccountId): Promise<Account | undefined> {
    return this.parts.repository.find(accountId);
  }

  /** How many active accounts nobody can sign in to, as the app is set up now. */
  countWithoutWay(): Promise<number> {
    return this.parts.repository.countWithoutWay(this.parts.ways);
  }

  /** How many active accounts belong to another sign-in service than the one that is set up now. */
  async countOfOtherServices(): Promise<number> {
    const { repository, ways } = this.parts;
    return ways.service === undefined ? 0 : repository.countOfOtherServices(ways.service);
  }

  /** An account with a password. */
  async add(by: Actor, typed: NewLogin, role: AccountRole): Promise<AddAccountResult> {
    if (by.role !== 'admin') return NOT_ALLOWED;
    const added = await this.save(typed, role, by.accountId, (...added) =>
      this.parts.repository.addLocal(...added),
    );
    return !added.ok && added.reason === 'will-be-second-account'
      ? invalid([accountProblem('email', 'addressOfService')])
      : added;
  }

  /** The admins who can sign in through this service at this moment, for the next two. */
  async adminsFrom(service: string): Promise<AdminsBefore> {
    return { service, admins: await this.parts.repository.adminsFrom(service) };
  }

  hasAdmin(): Promise<boolean> {
    return this.parts.repository.hasAdmin();
  }

  /** Whether `addFirstAdmin` can still make one. */
  async needsFirstAdmin(before?: AdminsBefore): Promise<boolean> {
    const { repository } = this.parts;
    if (await repository.hasLocalAdmin()) return false;
    if (before === undefined) return true;
    return !hasNewAdmin(before, await repository.adminsFrom(before.service));
  }

  /**
   * For whoever has shown that the app is theirs, for example with the code from its log. Works only while
   * no active admin has a password, and no other admin has come from the sign-in service than those of
   * `before`, also when it is asked several times at the same moment.
   *
   * It is the way back in when the service does not work, so it never ends at an address that an account from
   * the service has. It says so, and with `evenIfSecond` it makes a second account.
   */
  addFirstAdmin(
    typed: NewLogin,
    before?: AdminsBefore,
    evenIfSecond = false,
  ): Promise<AddAccountResult> {
    return this.save(typed, 'admin', undefined, (...added) =>
      this.parts.repository.addFirstAdmin(...added, before, evenIfSecond),
    );
  }

  /** All of them, in no order. */
  async list(
    by: Actor,
  ): Promise<{ readonly ok: true; readonly accounts: readonly ListedAccount[] } | NotAllowed> {
    if (by.role !== 'admin') return NOT_ALLOWED;
    const { repository, ways, deciding } = this.parts;
    const all = await repository.all();
    const admins = all.filter((each) => each.account.role === 'admin' && canSignInNow(each, ways));
    const accounts = all.map((each): ListedAccount => {
      const { hasPassword, services } = each;
      const { addressKnownBy: _, ...account } = each.account;
      return {
        ...account,
        signsInWith: [
          ...(hasPassword ? (['password'] as const) : []),
          ...(services.some((issuer) => issuer === ways.service) ? (['service'] as const) : []),
          ...(services.some((issuer) => issuer !== ways.service)
            ? (['another-service'] as const)
            : []),
        ],
        canSignIn: canSignInNow(each, ways),
        isLastAdmin: admins.length === 1 && admins[0] === each,
        serviceDecides: services.some((issuer) => issuer === deciding),
      };
    });
    return { ok: true, accounts };
  }

  /** Counts at once, in open sessions too. An admin can give up their own right as well. */
  async setRole(by: Actor, accountId: AccountId, role: AccountRole): Promise<ChangeAccountResult> {
    if (by.role !== 'admin') return NOT_ALLOWED;
    const { repository, ways, deciding } = this.parts;
    const entry = {
      ...this.entryOf(by.accountId),
      action: role === 'admin' ? 'admin-right-given' : 'admin-right-taken',
      details: { account: accountId },
    } as const;
    return answer(await repository.setRole(accountId, role, ways, entry, deciding));
  }

  /** Nobody can sign in with it any more, its sessions end, and the jobs that it asked for and that wait do not run. */
  async disable(by: Actor, accountId: AccountId): Promise<ChangeAccountResult> {
    if (by.role !== 'admin') return NOT_ALLOWED;
    const { repository, ways } = this.parts;
    const entry = {
      ...this.entryOf(by.accountId),
      action: 'account-disabled',
      details: { account: accountId },
    } as const;
    return answer(await repository.disable(accountId, ways, entry));
  }

  async enable(by: Actor, accountId: AccountId): Promise<ChangeAccountResult> {
    if (by.role !== 'admin') return NOT_ALLOWED;
    const entry = {
      ...this.entryOf(by.accountId),
      action: 'account-enabled',
      details: { account: accountId },
    } as const;
    return answer(await this.parts.repository.enable(accountId, entry));
  }

  /**
   * Replaces the password of an account that has one, and signs it out everywhere. The caller has made sure
   * that this is allowed, for example with a link for a new one. With the old password, it is `OwnPassword`.
   */
  async setPassword(
    accountId: AccountId,
    password: Secret,
    by: AccountId | undefined,
  ): Promise<
    { readonly ok: true } | Invalid | { readonly ok: false; readonly reason: 'no-password' }
  > {
    const problems = passwordProblems(password);
    if (problems.length > 0) return invalid(problems);
    const hash = await this.parts.hasher.hash(password);
    const entry = {
      ...this.entryOf(by),
      action: 'password-changed',
      details: { account: accountId },
    } as const;
    const isSet = await this.parts.repository.setPassword(accountId, hash, entry);
    return isSet ? { ok: true } : { ok: false, reason: 'no-password' };
  }

  private async save(
    typed: NewLogin,
    role: AccountRole,
    by: AccountId | undefined,
    add: AccountRepository['addLocal'],
  ): Promise<AddAccountResult> {
    const checked = checkNewLogin(typed);
    if (!checked.ok) return invalid(checked.problems);
    const { displayName, email, loginName } = checked;
    const id = asAccountId(this.parts.ids.newId());
    const passwordHash = await this.parts.hasher.hash(typed.password);
    // Whoever has shown that the app is theirs, or an admin, who passes the password on.
    const addressKnownBy = by === undefined ? 'operator' : 'admin';
    const added = await add(
      { id, displayName, email, addressKnownBy, role, loginName, passwordHash },
      { ...this.entryOf(by), action: 'account-added', details: { account: id, role } },
    );
    if (added === 'login-name-taken') return invalid([accountProblem('email', 'addressTaken')]);
    if (added === 'address-has-account') return { ok: false, reason: 'will-be-second-account' };
    return added === 'added' ? { ok: true, accountId: id } : { ok: false, reason: added };
  }

  /** What all entries of this service have in common. */
  private entryOf(accountId: AccountId | undefined): {
    readonly id: AuditEntryId;
    readonly personId: undefined;
    readonly accountId: AccountId | undefined;
  } {
    return { id: asAuditEntryId(this.parts.ids.newId()), personId: undefined, accountId };
  }
}

/** Whether one of the admins from the service was not there `before`. */
export const hasNewAdmin = (before: AdminsBefore, now: readonly AccountId[]): boolean =>
  now.some((admin) => !before.admins.includes(admin));

/** The same as what the repository counts when it looks for the last admin. */
const canSignInNow = (
  { account, hasPassword, services }: AccountWithLogins,
  { password, service }: WaysToSignIn,
): boolean =>
  account.status === 'active' &&
  ((password && hasPassword) || services.some((issuer) => issuer === service));

const answer = (changed: AccountChanged): ChangeAccountResult =>
  changed === 'changed' || changed === 'unchanged' ? { ok: true } : { ok: false, reason: changed };
