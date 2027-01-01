import type { AccountId } from '../../ids.js';
import type { WaysToSignIn } from '../../ports/account-repository.js';
import type { ExternalIdentity } from '../../ports/auth-provider.js';
import type { IdGenerator } from '../../ports/id-generator.js';
import type { Logger } from '../../ports/logger.js';
import type {
  AnswerForSession,
  ServiceAccountRepository,
} from '../../ports/service-account-repository.js';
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
import { checkPerson } from './service-answer.js';
import { accessOf, checkServiceRules, type ServiceRules } from './service-rules.js';

export type ServiceAccountResult =
  | { readonly ok: true; readonly accountId: AccountId }
  | { readonly ok: false; readonly reason: ServiceRefusal };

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
  Record<Exclude<ServiceRefusal, 'account-not-active'> | NotDone, InTheLog>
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
    // Somebody here has disabled it on purpose, so that is no problem that anybody has to look at.
    if (result.why !== 'account-not-active') this.log(result.why, IN_THE_LOG[result.why]);
    return { ok: false, reason: result.why };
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
