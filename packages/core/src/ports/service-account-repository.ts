import type { NewAuditEntry } from '../audit/audit-entry.js';
import type { AccountId } from '../ids.js';
import type { AccountRole } from './access-repository.js';
import type { Account, ProvenAccount, WaysToSignIn } from './account-repository.js';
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
  /** The account that this person was disconnected from. Only when they have none now. */
  readonly disconnectedFrom: AccountId | undefined;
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
  /** When the service vouches for the address that the account has after this. */
  readonly addressKnownBy?: 'service' | undefined;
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

/** What there is when an account with a password is to be connected with a person of the service. */
export interface FoundForConnection {
  readonly account: Account;
  /** The `subject` of the person of this service with whom the account is connected already. */
  readonly connectedWith: string | undefined;
  /** Whether another account is connected with this person. */
  readonly isPersonTaken: boolean;
  /**
   * Whether nobody else is an admin who can sign in. It says nothing about this account, because that one
   * may get its only way to sign in by being connected.
   */
  readonly isOnlyAdmin: boolean;
}

/** What to do about it. What is left out stays as it is. */
export interface ConnectStep<Answer> extends Pick<
  ServiceSignInStep<Answer>,
  'answer' | 'role' | 'entries' | 'session'
> {
  /** Connects them. Fails when one of the two is connected already. */
  readonly connect?: Pick<NewServiceAccount, 'identityId' | 'address'> | undefined;
}

export interface Disconnect {
  readonly issuer: string;
  readonly proven: ProvenAccount;
  /** For the audit trail. */
  readonly entry: NewAuditEntry;
  /** Begins after the others have ended. */
  readonly session: SessionToAdd | undefined;
}

export type Disconnected =
  | 'disconnected'
  /** It was not connected, so nothing was done or written down. */
  | 'not-connected'
  /** The account is not active, or this is not its password any more. */
  | 'not-proven';

/** What somebody does whose account has no password, right after they have signed in at the service. */
export interface FirstPasswordToAdd {
  readonly accountId: AccountId;
  /** Who has signed in there. */
  readonly person: Pick<ServicePerson, 'issuer' | 'subject'>;
  /** From `PasswordHasher`, never the password. */
  readonly passwordHash: string;
  /** For the audit trail. */
  readonly entry: NewAuditEntry;
  /** Begins after all others have ended. */
  readonly session: SessionToAdd;
}

export type FirstPasswordAdded =
  | 'added'
  /** The account is not active, or this person is not the one who is connected with it. */
  | 'not-theirs'
  /** It got one in the meantime. This never replaces a password. */
  | 'has-password'
  /** Another account signs in with the address of this one. */
  | 'login-name-taken';

/** How an account can sign in. */
export interface Connection {
  /** What the service said about the address the last time. Undefined when it is not connected. */
  readonly connectedWith: ServiceAddress | undefined;
  readonly hasPassword: boolean;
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

  /** Nobody is connected with a service that has another `issuer`. */
  connectionOf(accountId: AccountId, issuer: string): Promise<Connection>;
  /**
   * As `signIn`, in one step that takes turns with all the others. Undefined, without asking `decide`, when
   * the account is not active, or when this is not its password any more.
   *
   * An account has one person of each service at most, and a person one account. The database keeps that as
   * well. Connecting ends what `disconnect` has remembered about this person.
   */
  connect<Answer>(
    person: Omit<ServicePerson, 'loginName'>,
    account: ProvenAccount,
    ways: WaysToSignIn,
    decide: (found: FoundForConnection) => ConnectStep<Answer>,
  ): Promise<Answer | undefined>;
  /**
   * Takes the service away from an account that has a password, and ends its sessions that began there. All
   * of it is one step. It remembers whose the person was: without that, they would get another, empty
   * account when they come the next time.
   */
  disconnect(disconnect: Disconnect): Promise<Disconnected>;
  /** Which account this person has. */
  accountOf(person: Pick<ServicePerson, 'issuer' | 'subject'>): Promise<AccountId | undefined>;
  /**
   * Gives an account its first password, with which it signs in with its own address. All its sessions end,
   * and one begins. It is one step that takes turns with all the others, and looks at everything again in it:
   * with any other answer than `added`, nothing was changed.
   */
  addFirstPassword(first: FirstPasswordToAdd): Promise<FirstPasswordAdded>;
}
