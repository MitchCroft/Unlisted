import type { NewAuditEntry } from '../audit/audit-entry.js';
import type { AccountId } from '../ids.js';
import type { AccountRole } from './access-repository.js';
import type { Account, WaysToSignIn } from './account-repository.js';
import type { SessionQuestion, SessionToAdd } from './session-repository.js';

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

/** An answer of the service about somebody who is signed in. */
export interface AnswerForSession extends SessionQuestion {
  readonly accountId: AccountId;
  /** Sealed. Undefined when the one that is stored still counts. */
  readonly refreshToken: string | undefined;
}

export interface FoundForAnswer {
  /** Undefined when this person has no account any more, or another one than that of the session. */
  readonly known: KnownServiceAccount | undefined;
  /**
   * Whether the service has said something about this account since the question was asked: somebody signed
   * in, or another session had an answer. So this answer can be the older one of the two.
   */
  readonly hasNewerAnswer: boolean;
}

/** What to do after such an answer. What is left out stays as it is. */
export interface ServiceAnswerStep<Answer> extends Pick<
  ServiceSignInStep<Answer>,
  'answer' | 'role' | 'endsSessions' | 'entries'
> {
  /** The service vouches for them, so the session counts as asked about from now on. */
  readonly vouches: boolean;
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
  /**
   * The same for an answer about a session that is open. The refresh token is stored in this step too, also
   * when the service does not vouch for them. Undefined, and nothing is changed, when the session has ended or
   * this is not its last question.
   */
  takeAnswer<Answer>(
    answer: AnswerForSession,
    person: Omit<ServicePerson, 'loginName'>,
    ways: WaysToSignIn,
    decide: (found: FoundForAnswer) => ServiceAnswerStep<Answer>,
  ): Promise<Answer | undefined>;
}
