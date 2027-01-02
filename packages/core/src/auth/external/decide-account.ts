import { asAuditEntryId, type NewAuditEntry } from '../../audit/audit-entry.js';
import { asAccountId, type AccountId } from '../../ids.js';
import type { Account } from '../../ports/account-repository.js';
import type {
  FoundForAnswer,
  FoundForService,
  KnownServiceAccount,
  ServiceAddress,
  ServiceAnswerStep,
  ServiceSignInStep,
} from '../../ports/service-account-repository.js';
import type { AccountRole } from '../../ports/access-repository.js';
import type { SessionToAdd } from '../../ports/session-repository.js';
import { loginNameOf } from '../login-name.js';
import type { CheckedPerson } from './service-answer.js';
import { domainOf, type Access, type ServiceRules } from './service-rules.js';

/** Why somebody from the service does not get in. The log and the audit trail have the same words. */
export type ServiceRefusal =
  /** They are in neither of the two groups. */
  | 'no-access'
  /** A group is set, and the answer does not say which ones they are in. */
  | 'groups-missing'
  /** Their account is disabled. */
  | 'account-not-active'
  /** An account has their address, and nobody knows whether it is theirs. Nothing was connected or made. */
  | 'address-has-account'
  /** Somebody has disconnected an account from them, on purpose. So nothing is connected or made. */
  | 'was-disconnected'
  /** They may use the app, have no account, and get none by signing in. */
  | 'no-account'
  /** As `no-account`: there is a list of domains, and the service does not vouch for their address. */
  | 'address-not-confirmed'
  /** As `no-account`: the domain of their address is not on the list. */
  | 'domain-not-allowed'
  /** What the service gives is no address. */
  | 'address-unusable'
  /** What the service gives cannot say who it is. */
  | 'subject-unusable';

/** The same for the audit trail, with the account that they have, if they have one. */
export type ServiceFailure =
  | {
      readonly why: 'no-access' | 'groups-missing' | 'account-not-active' | 'was-disconnected';
      readonly account: AccountId;
    }
  | { readonly why: Exclude<ServiceRefusal, 'account-not-active' | 'was-disconnected'> };

/** What was not done about somebody who has an account. Whoever runs the app can do something about it. */
export type NotDone =
  /** They are in no group for admins any more, and nobody else is an admin who can sign in. */
  | 'last-admin-stays'
  /** Their new address is that of another account. */
  | 'new-address-has-account'
  /** The service does not vouch for their new address, so the old one stays (#455). */
  | 'new-address-not-confirmed';

export interface Decided {
  /** The account, or why they do not get in. */
  readonly result: AccountId | ServiceFailure;
  readonly notDone: readonly NotDone[];
}

/** The session for somebody who gets in, and whether they become an admin in the same step. */
export type SessionOf = (accountId: AccountId, becomesAdmin: boolean) => SessionToAdd;

export interface Asked {
  readonly person: CheckedPerson;
  readonly access: Access | undefined;
  readonly rules: ServiceRules;
  /** Whether somebody without an account can get one by signing in. */
  readonly makesAccounts: boolean;
  readonly newId: () => string;
  /** Without it, no session begins. */
  readonly sessionOf?: SessionOf | undefined;
}

/**
 * The rules, without anything around them (docs/design.md, Matching and auto-provisioning). Call it only
 * inside the step that does what it says, because what was found can change right after.
 */
export function decideAccount(found: FoundForService, asked: Asked): ServiceSignInStep<Decided> {
  return found.known === undefined
    ? decideNew(found, asked)
    : decideKnown(found.known, found.isAddressTaken, asked);
}

/** What becomes of a session that is open, after the service was asked about them again. */
export interface DecidedAgain {
  /** Why the service does not vouch for them. Undefined when it does. */
  readonly why: 'no-access' | 'groups-missing' | 'account-gone' | undefined;
  readonly notDone: readonly NotDone[];
}

/**
 * The same rules for somebody who is signed in. Only their groups decide. Their address stays as it is until
 * they sign in again, and nobody gets an account by this.
 */
export function decideAgain(
  { known, hasNewerAnswer }: FoundForAnswer,
  access: Access | undefined,
  newId: () => string,
): ServiceAnswerStep<DecidedAgain> {
  if (known?.account.status !== 'active') {
    return { answer: { why: 'account-gone', notDone: [] }, vouches: false };
  }
  // That is no answer about them, so nobody loses anything by it, and nobody stays any longer either.
  if (access === undefined)
    return { answer: { why: 'groups-missing', notDone: [] }, vouches: false };
  const { role, notDone, entries } = nextRole(known.account, access, known.isLastAdmin, newId);
  if (!access.mayEnter) {
    const answer = { why: 'no-access', notDone } as const;
    return { answer, role, entries, endsSessions: true, vouches: false };
  }
  const answer = { why: undefined, notDone };
  // This answer can be the older one. It may take a right away, and never give one back that is gone.
  if (role === 'admin' && hasNewerAnswer) return { answer, vouches: true };
  return { answer, role, entries, vouches: true };
}

function decideKnown(
  known: KnownServiceAccount,
  isAddressTaken: boolean,
  { person, access, newId, sessionOf }: Asked,
): ServiceSignInStep<Decided> {
  const { account } = known;
  const refused = (why: 'account-not-active' | 'groups-missing'): { readonly answer: Decided } => ({
    answer: { result: { why, account: account.id }, notDone: [] },
  });
  if (account.status !== 'active') return refused('account-not-active');
  // Not the same as being in no group, so nobody loses anything by it.
  if (access === undefined) return refused('groups-missing');

  const { role, ...changes } = nextRole(account, access, known.isLastAdmin, newId);
  const notDone = [...changes.notDone];
  const entries = [...changes.entries];
  if (!access.mayEnter) {
    const result = { why: 'no-access', account: account.id } as const;
    return { answer: { result, notDone }, role, endsSessions: true, entries };
  }

  const address = nextAddress(known.address, person, isAddressTaken);
  const isAddressNew = typeof address === 'object' && address.email !== known.address.email;
  if (typeof address === 'string') notDone.push(address);
  // Whoever has a password signs in with the address of the account, so that one changes only here.
  const email = isAddressNew && !known.hasPassword ? address.email : undefined;
  if (email !== undefined) entries.push(changeOf(account, 'address-changed', newId));
  // Only a word that says more than the one before. It never goes back when the service says less.
  const vouchesForStored =
    account.addressKnownBy === 'nobody' &&
    person.address.isVerified &&
    loginNameOf(account.email) === person.loginName;
  const addressKnownBy = email !== undefined || vouchesForStored ? 'service' : undefined;
  return {
    answer: { result: account.id, notDone },
    role,
    email,
    addressKnownBy,
    address: typeof address === 'string' ? undefined : address,
    entries,
    session: sessionOf?.(account.id, role === 'admin'),
  };
}

/** What the groups change about the admin right. `isLastAdmin` is whether nobody else would be left. */
export function nextRole(
  account: Account,
  { isAdmin }: Access,
  isLastAdmin: boolean,
  newId: () => string,
): {
  /** Undefined when it stays as it is. */
  readonly role: AccountRole | undefined;
  readonly notDone: readonly NotDone[];
  readonly entries: readonly NewAuditEntry[];
} {
  const wanted = isAdmin === undefined ? account.role : isAdmin ? 'admin' : 'user';
  if (wanted === account.role) return { role: undefined, notDone: [], entries: [] };
  if (wanted === 'user' && isLastAdmin) {
    return { role: undefined, notDone: ['last-admin-stays'], entries: [] };
  }
  const action = wanted === 'admin' ? 'admin-right-given' : 'admin-right-taken';
  return { role: wanted, notDone: [], entries: [changeOf(account, action, newId)] };
}

/** What becomes of the stored address, or why it stays. Undefined when the service says the same as before. */
function nextAddress(
  before: ServiceAddress,
  { address: now, loginName }: CheckedPerson,
  isTaken: boolean,
): ServiceAddress | NotDone | undefined {
  if (loginNameOf(before.email) === loginName) {
    // It counts as confirmed only for as long as the service says so.
    return before.isVerified === now.isVerified
      ? undefined
      : { email: before.email, isVerified: now.isVerified };
  }
  if (isTaken) return 'new-address-has-account';
  return now.isVerified ? now : 'new-address-not-confirmed';
}

function decideNew(
  found: FoundForService,
  { person, access, rules, makesAccounts, newId, sessionOf }: Asked,
): ServiceSignInStep<Decided> {
  const { disconnectedFrom: account } = found;
  if (account !== undefined && access?.mayEnter === true) {
    return { answer: { result: { why: 'was-disconnected', account }, notDone: [] } };
  }
  const why = whyNoneIsMade(found, { person, access, rules, makesAccounts });
  if (why !== undefined) return { answer: { result: { why }, notDone: [] } };
  const id = asAccountId(newId());
  const role = access?.isAdmin === true ? 'admin' : 'user';
  const { address, displayName } = person;
  return {
    answer: { result: id, notDone: [] },
    add: { id, identityId: newId(), displayName, role, address },
    entries: [{ ...nobodyHere(newId), action: 'account-added', details: { account: id, role } }],
    session: sessionOf?.(id, role === 'admin'),
  };
}

function whyNoneIsMade(
  { isAddressTaken, hasAdmin }: FoundForService,
  { person, access, rules, makesAccounts }: Omit<Asked, 'newId' | 'sessionOf'>,
): Exclude<ServiceRefusal, 'account-not-active' | 'was-disconnected'> | undefined {
  if (access === undefined) return 'groups-missing';
  if (!access.mayEnter) return 'no-access';
  // Before anything about new accounts: somebody who has one already is not to get another, empty one.
  if (isAddressTaken) return 'address-has-account';
  // Somebody of the group for admins can be the first one, whatever is set about accounts (#164).
  const isFirstAdmin = access.isAdmin === true && !hasAdmin;
  if (!makesAccounts && !isFirstAdmin) return 'no-account';
  if (rules.allowedDomains === undefined) return undefined;
  if (!person.address.isVerified) return 'address-not-confirmed';
  return rules.allowedDomains.includes(domainOf(person.loginName))
    ? undefined
    : 'domain-not-allowed';
}

const changeOf = (
  { id }: Account,
  action: 'admin-right-given' | 'admin-right-taken' | 'address-changed',
  newId: () => string,
): NewAuditEntry => ({ ...nobodyHere(newId), action, details: { account: id } });

/** The groups and the service decide, and nobody who has an account here. */
const nobodyHere = (
  newId: () => string,
): Readonly<Pick<NewAuditEntry, 'id' | 'personId' | 'accountId'>> => ({
  id: asAuditEntryId(newId()),
  personId: undefined,
  accountId: undefined,
});
