import { asAuditEntryId } from '../../audit/audit-entry.js';
import type { AccountId } from '../../ids.js';
import type { ProvenAccount, WaysToSignIn } from '../../ports/account-repository.js';
import type { ExternalIdentity } from '../../ports/auth-provider.js';
import type { IdGenerator } from '../../ports/id-generator.js';
import type { Logger } from '../../ports/logger.js';
import type {
  AnswerForSession,
  Connection,
  Disconnected,
  FirstPasswordAdded,
  ServiceAccountRepository,
} from '../../ports/service-account-repository.js';
import type { SessionToAdd } from '../../ports/session-repository.js';
import type { Timers } from '../../ports/timers.js';
import type { ProblemCode } from '../../problems/problems.js';
import type { FailedSignIns } from '../failed-sign-ins.js';
import { OnceAnHour } from '../once-an-hour.js';
import {
  decideAccount,
  decideAgain,
  type Decided,
  type NotDone,
  type ServiceRefusal,
  type SessionOf,
} from './decide-account.js';
import { decideConnection, type ConnectRefusal } from './decide-connection.js';
import { checkPerson } from './service-answer.js';
import { accessOf, checkServiceRules, type ServiceRules } from './service-rules.js';

export type ServiceAccountResult =
  | { readonly ok: true; readonly accountId: AccountId }
  | {
      readonly ok: false;
      readonly reason: ServiceRefusal;
      /** With `was-disconnected`. */
      readonly disconnectedFrom?: AccountId;
    };

export type ConnectResult =
  | { readonly ok: true }
  /** With `not-proven`, the account is not active, or has another password by now. */
  | { readonly ok: false; readonly reason: ConnectRefusal | 'not-proven' };

export interface ServiceAccountsParts {
  readonly repository: ServiceAccountRepository;
  readonly ids: IdGenerator;
  readonly failed: Pick<FailedSignIns, 'add'>;
  readonly logger: Logger;
  readonly timers: Pick<Timers, 'now'>;
  readonly ways: WaysToSignIn & { readonly service: string };
  readonly rules: ServiceRules;
}

/** With what the log says about each. None of it names anybody, and the audit trail has the accounts. */
type InTheLog = readonly [ProblemCode, string];
const IN_THE_LOG: Readonly<
  Record<
    | Exclude<ServiceRefusal, 'account-not-active' | 'was-disconnected'>
    | Exclude<ConnectRefusal, 'loses-admin-right'>
    | NotDone,
    InTheLog
  >
> = {
  'groups-missing': [
    'SIGNIN-01',
    'The sign-in service did not say which groups somebody is in, so they were refused',
  ],
  'no-access': [
    'SIGNIN-02',
    'Somebody from the sign-in service was refused, because they are in none of the groups',
  ],
  'address-has-account': [
    'SIGNIN-03',
    'Somebody from the sign-in service was refused, because an account has their address already',
  ],
  'new-address-has-account': [
    'SIGNIN-03',
    'An address that changed at the sign-in service was not taken over, because another account has it',
  ],
  'last-admin-stays': [
    'SIGNIN-04',
    'Somebody is not in the group for admins any more, and stays an admin, because nobody else is one',
  ],
  'address-unusable': [
    'SIGNIN-05',
    'Somebody from the sign-in service was refused, because what it gives as their address is none',
  ],
  'subject-unusable': [
    'SIGNIN-05',
    'Somebody from the sign-in service was refused, because Unlisted cannot store what it gives as their id',
  ],
  'new-address-not-confirmed': [
    'SIGNIN-05',
    'An address that changed at the sign-in service was not taken over, because the service does not ' +
      'say that it is verified',
  ],
  'person-has-account': [
    'SIGNIN-16',
    'An account was not connected with somebody from the sign-in service, because they have another one',
  ],
  'account-has-service': [
    'SIGNIN-16',
    'An account was not connected with somebody from the sign-in service, because it is connected with ' +
      'somebody else there',
  ],
  'no-account': [
    'SIGNIN-06',
    'Somebody from the sign-in service was refused, because they have no account and get none by themselves',
  ],
  'address-not-confirmed': [
    'SIGNIN-06',
    'Somebody from the sign-in service got no account, because the service does not say that their ' +
      'address is verified',
  ],
  'domain-not-allowed': [
    'SIGNIN-06',
    'Somebody from the sign-in service got no account, because the domain of their address is not allowed',
  ],
};

const ADDRESS_TAKEN: InTheLog = [
  'SIGNIN-17',
  'Somebody could not choose a first password, because another account signs in with their address',
];

/** The same about somebody who is signed in. */
const WHILE_SIGNED_IN: Readonly<Record<'groups-missing' | 'no-access', InTheLog>> = {
  'groups-missing': [
    'SIGNIN-01',
    'The sign-in service was asked again about somebody who is signed in, and did not say which groups ' +
      'they are in. They stay signed in for an hour at most after the last answer',
  ],
  'no-access': [
    'SIGNIN-02',
    'Somebody was signed out, because they are in none of the groups at the sign-in service any more',
  ],
};

/**
 * Which account somebody gets who signs in through the sign-in service. The service only says who it is.
 * Who gets in is decided here, with each sign-in.
 *
 * The session begins in the same step, so nobody gets one whose account was disabled a moment before.
 */
export class ServiceAccounts {
  private readonly rules: ServiceRules;
  private readonly told = new Map<string, OnceAnHour>();

  /** Throws a `ServiceRulesError` for a setting that nobody can have meant. */
  constructor(private readonly parts: ServiceAccountsParts) {
    this.rules = checkServiceRules(parts.rules);
  }

  /** With `sessionOf`, whoever gets in has this session, stored in the same step. */
  async accountFor(who: ExternalIdentity, sessionOf?: SessionOf): Promise<ServiceAccountResult> {
    const { repository, ids, ways } = this.parts;
    const { service: issuer } = ways;
    // The last admin is counted with the one from the settings, so the two must never differ.
    if (who.issuer !== issuer) throw new Error('This person comes from another sign-in service');
    const person = checkPerson(who);
    if (typeof person === 'string') return this.tell({ result: { why: person }, notDone: [] });
    const { subject, loginName } = person;
    const asked = {
      person,
      access: accessOf(who.groups, this.rules),
      rules: this.rules,
      // Nobody can be invited then, so nobody new could get in otherwise (#15).
      makesAccounts: this.rules.automaticAccounts || !ways.password,
      newId: () => ids.newId(),
      sessionOf,
    };
    const decided = await repository.signIn({ issuer, subject, loginName }, ways, (found) =>
      decideAccount(found, asked),
    );
    return this.tell(decided);
  }

  /** Whether the app can use what the service says about them. If not, it is in the log. */
  isUsable(who: ExternalIdentity): boolean {
    const person = checkPerson(who);
    if (typeof person === 'string') this.log(person, IN_THE_LOG[person]);
    return typeof person !== 'string';
  }

  /** How an account can sign in. */
  connectionOf(accountId: AccountId): Promise<Connection> {
    const { repository, ways } = this.parts;
    return repository.connectionOf(accountId, ways.service);
  }

  /**
   * Connects an account with somebody from the service, who signs in to it from then on. Nothing else about
   * the account changes but the admin right, which the groups decide about as for everybody from there.
   */
  async connect(
    who: ExternalIdentity,
    account: ProvenAccount,
    more: { readonly withoutAdminRight: boolean; readonly sessionOf?: SessionOf | undefined },
  ): Promise<ConnectResult> {
    const { repository, ids, ways } = this.parts;
    const person = checkPerson(who);
    if (who.issuer !== ways.service || typeof person === 'string') {
      throw new Error('This person cannot be connected');
    }
    const { subject } = person;
    const asked = {
      ...more,
      person,
      access: accessOf(who.groups, this.rules),
      newId: () => ids.newId(),
    };
    const decided = await repository.connect(
      { issuer: who.issuer, subject },
      account,
      ways,
      (found) => decideConnection(found, asked),
    );
    if (decided === undefined) return { ok: false, reason: 'not-proven' };
    const { why, notDone } = decided;
    for (const each of notDone) this.log(each, IN_THE_LOG[each]);
    if (why === undefined) return { ok: true };
    // They are asked about it next, so nothing is wrong.
    if (why !== 'loses-admin-right') this.log(why, IN_THE_LOG[why]);
    return { ok: false, reason: why };
  }

  /**
   * Only the password is left afterwards, so call it only while people can sign in with one. Neither the
   * address nor the groups connect the two again: only `connect` does.
   */
  disconnect(proven: ProvenAccount, session?: SessionToAdd): Promise<Disconnected> {
    const { repository, ids, ways } = this.parts;
    if (!ways.password) throw new Error('Nobody could sign in to this account any more');
    return repository.disconnect({
      issuer: ways.service,
      proven,
      entry: {
        id: asAuditEntryId(ids.newId()),
        personId: undefined,
        accountId: proven.accountId,
        action: 'service-disconnected',
        details: { account: proven.accountId },
      },
      session,
    });
  }

  /** Which account this person is connected with. */
  accountOf({ issuer, subject }: ExternalIdentity): Promise<AccountId | undefined> {
    return this.parts.repository.accountOf({ issuer, subject });
  }

  /**
   * Gives an account its first password, for the person with this `subject` who has just signed in at the
   * service for it. All its sessions end, and `session` begins.
   */
  async addFirstPassword({
    accountId,
    subject,
    passwordHash,
    session,
  }: {
    readonly accountId: AccountId;
    readonly subject: string;
    readonly passwordHash: string;
    readonly session: SessionToAdd;
  }): Promise<FirstPasswordAdded> {
    const { repository, ids, ways } = this.parts;
    if (!ways.password) throw new Error('Nobody signs in with a password here');
    const added = await repository.addFirstPassword({
      ...{ accountId, passwordHash, session },
      person: { issuer: ways.service, subject },
      entry: {
        id: asAuditEntryId(ids.newId()),
        personId: undefined,
        accountId,
        action: 'first-password-chosen',
        details: { account: accountId },
      },
    });
    if (added === 'login-name-taken') this.log('address-taken', ADDRESS_TAKEN);
    return added;
  }

  /**
   * Does what follows from an answer about somebody who is signed in, and stores the answer with it. False
   * when their session is over.
   */
  async follow(who: ExternalIdentity, answer: AnswerForSession): Promise<boolean> {
    const { repository, ids, ways } = this.parts;
    const { issuer, subject } = who;
    if (issuer !== ways.service) throw new Error('This person comes from another sign-in service');
    const access = accessOf(who.groups, this.rules);
    const decided = await repository.takeAnswer(answer, { issuer, subject }, ways, (found) =>
      decideAgain(found, access, () => ids.newId()),
    );
    // Something else has happened to the session in the meantime, and that counts.
    if (decided === undefined) return true;
    const { why, notDone } = decided;
    for (const each of notDone) this.log(each, IN_THE_LOG[each]);
    if (why === undefined) return true;
    if (why !== 'account-gone') this.log(`signed in, ${why}`, WHILE_SIGNED_IN[why], why);
    return why === 'groups-missing';
  }

  /** Only after everything is stored, so that nothing is told that did not happen. */
  private tell({ result, notDone }: Decided): ServiceAccountResult {
    for (const each of notDone) this.log(each, IN_THE_LOG[each]);
    if (typeof result === 'string') return { ok: true, accountId: result };
    this.parts.failed.add(result);
    const { why } = result;
    if (why === 'was-disconnected') {
      return { ok: false, reason: why, disconnectedFrom: result.account };
    }
    // Somebody here has disabled it on purpose, so that is no problem that anybody has to look at.
    if (why !== 'account-not-active') this.log(why, IN_THE_LOG[why]);
    return { ok: false, reason: why };
  }

  /** Each `key` once an hour. */
  private log(key: string, [problemCode, message]: InTheLog, why = key): void {
    const once = this.told.get(key) ?? new OnceAnHour(this.parts.timers);
    this.told.set(key, once);
    once.run(() => {
      this.parts.logger.warn(`${message}. This is logged once an hour at most`, {
        problemCode,
        why,
      });
    });
  }
}
