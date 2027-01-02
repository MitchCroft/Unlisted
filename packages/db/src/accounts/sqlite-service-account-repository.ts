import { asAccountId } from '@unlisted/core';
import type {
  AccountId,
  AnswerForSession,
  Clock,
  Connection,
  ConnectStep,
  Disconnect,
  Disconnected,
  FirstPasswordAdded,
  FirstPasswordToAdd,
  FoundForAnswer,
  FoundForConnection,
  FoundForService,
  KnownServiceAccount,
  ProvenAccount,
  ServiceAccountRepository,
  ServiceAnswerStep,
  ServicePerson,
  ServiceSignInStep,
  WaysToSignIn,
} from '@unlisted/core';
import { and, eq, or, sql } from 'drizzle-orm';
import { account, disconnectedIdentity, identity, localLogin, session } from '../schema/sqlite.js';
import { answeredValues, heardSince } from '../sessions/session-row.js';
import { addSession, isAskedWith } from '../sessions/sqlite-session-steps.js';
import {
  addedIdentity,
  addedServiceAccount,
  changedValues,
  isTaken,
  signsInWith,
  toAccount,
  toAddress,
  whyNoFirstPassword,
} from './account-row.js';
import {
  alone,
  endLinks,
  endSessions,
  findProven,
  hasAdmin,
  adminsWhoCanSignIn,
  isLastAdmin,
  record,
  type Database,
  type Transaction,
} from './sqlite-account-steps.js';

export class SqliteServiceAccountRepository implements ServiceAccountRepository {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  signIn<Answer>(
    person: ServicePerson,
    ways: WaysToSignIn,
    decide: (found: FoundForService) => ServiceSignInStep<Answer>,
  ): Promise<Answer> {
    return alone(this.db, (tx) => {
      const found = lookFor(tx, person, ways);
      const step = decide(found);
      const now = this.clock.now();
      if (step.add !== undefined) {
        tx.insert(account).values(addedServiceAccount(step.add, now)).run();
        tx.insert(identity).values(addedIdentity(step.add, person)).run();
      }
      if (found.known !== undefined) {
        const { id } = found.known.account;
        const changed = changedValues(step);
        if (changed.account !== undefined) {
          tx.update(account)
            .set({ ...changed.account, updatedAt: now })
            .where(eq(account.id, id))
            .run();
          endLinks(tx, id, step);
        }
        if (changed.identity !== undefined) {
          tx.update(identity).set(changed.identity).where(isWho(person)).run();
        }
        if (step.endsSessions === true) endSessions(tx, id);
      }
      for (const entry of step.entries ?? []) record(tx, entry, now);
      if (step.session !== undefined) addSession(tx, step.session, now);
      return step.answer;
    });
  }

  takeAnswer<Answer>(
    answer: AnswerForSession,
    person: Who,
    ways: WaysToSignIn,
    decide: (found: FoundForAnswer) => ServiceAnswerStep<Answer>,
  ): Promise<Answer | undefined> {
    return alone(this.db, (tx) => {
      const { accountId } = answer;
      const asked = tx
        .select({ tokenHash: session.tokenHash })
        .from(session)
        .where(and(isAskedWith(answer), eq(session.accountId, accountId)))
        .get();
      if (asked === undefined) return undefined;
      const known = findKnown(tx, person, ways);
      const time = sql`${session.askedAt.mapToDriverValue(answer.askedAt)}`;
      const newer = tx
        .select({ tokenHash: session.tokenHash })
        .from(session)
        .where(heardSince(answer, time))
        .limit(1)
        .all();
      const step = decide({
        known: known?.account.id === accountId ? known : undefined,
        hasNewerAnswer: newer.length > 0,
      });
      const now = this.clock.now();
      const changed = changedValues(step);
      if (known !== undefined && changed.account !== undefined) {
        tx.update(account)
          .set({ ...changed.account, updatedAt: now })
          .where(eq(account.id, accountId))
          .run();
        endLinks(tx, accountId, step);
      }
      const values = answeredValues(answer, step.vouches, now);
      if (values !== undefined) tx.update(session).set(values).where(isAskedWith(answer)).run();
      if (step.endsSessions === true) endSessions(tx, accountId);
      for (const entry of step.entries ?? []) record(tx, entry, now);
      return step.answer;
    });
  }

  async connectionOf(accountId: AccountId, issuer: string): Promise<Connection> {
    const [row] = await this.db
      .select({ identity, login: localLogin.accountId })
      .from(account)
      .leftJoin(identity, isOfAccount(accountId, issuer))
      .leftJoin(localLogin, eq(localLogin.accountId, account.id))
      .where(eq(account.id, accountId));
    return {
      connectedWith: row?.identity ? toAddress(row.identity) : undefined,
      hasPassword: typeof row?.login === 'string',
    };
  }

  connect<Answer>(
    person: Who,
    proven: ProvenAccount,
    ways: WaysToSignIn,
    decide: (found: FoundForConnection) => ConnectStep<Answer>,
  ): Promise<Answer | undefined> {
    return alone(this.db, (tx) => {
      const found = findProven(tx, proven);
      if (found === undefined) return undefined;
      const { accountId } = proven;
      const own = ofAccount(tx, accountId, person.issuer);
      const holder = tx
        .select({ accountId: identity.accountId })
        .from(identity)
        .where(isWho(person))
        .get();
      const admins = adminsWhoCanSignIn(tx, ways);
      const step = decide({
        account: found,
        connectedWith: own?.subject,
        isPersonTaken: holder !== undefined && holder.accountId !== accountId,
        isOnlyAdmin: admins.every((id) => id === accountId),
      });
      const now = this.clock.now();
      if (step.connect !== undefined) {
        tx.insert(identity)
          .values(addedIdentity({ id: accountId, ...step.connect }, person))
          .run();
        tx.delete(disconnectedIdentity).where(wasWho(person)).run();
      }
      if (step.role !== undefined) {
        tx.update(account)
          .set({ role: step.role, updatedAt: now })
          .where(eq(account.id, accountId))
          .run();
      }
      endLinks(tx, accountId, {
        role: step.role,
        isConnected: step.connect !== undefined,
      });
      for (const entry of step.entries ?? []) record(tx, entry, now);
      if (step.session !== undefined) addSession(tx, step.session, now);
      return step.answer;
    });
  }

  disconnect({ issuer, proven, entry, session: begins }: Disconnect): Promise<Disconnected> {
    return alone(this.db, (tx) => {
      if (findProven(tx, proven) === undefined) return 'not-proven';
      const { accountId } = proven;
      const own = ofAccount(tx, accountId, issuer);
      if (own === undefined) return 'not-connected';
      const now = this.clock.now();
      tx.delete(identity).where(isOfAccount(accountId, issuer)).run();
      tx.insert(disconnectedIdentity).values({ issuer, subject: own.subject, accountId }).run();
      tx.delete(session)
        .where(and(eq(session.accountId, accountId), eq(session.method, 'service')))
        .run();
      record(tx, entry, now);
      if (begins !== undefined) addSession(tx, begins, now);
      return 'disconnected';
    });
  }

  async accountOf(person: Who): Promise<AccountId | undefined> {
    const [row] = await this.db
      .select({ accountId: identity.accountId })
      .from(identity)
      .where(isWho(person));
    return row && asAccountId(row.accountId);
  }

  addFirstPassword(first: FirstPasswordToAdd): Promise<FirstPasswordAdded> {
    return alone(this.db, (tx) => {
      const { accountId, person, passwordHash, entry, session: begins } = first;
      const theirs = tx
        .select({ account })
        .from(identity)
        .innerJoin(account, eq(account.id, identity.accountId))
        .where(and(isWho(person), eq(identity.accountId, accountId)))
        .get();
      const found = theirs && toAccount(theirs.account);
      if (found?.status !== 'active') return 'not-theirs';
      const loginName = signsInWith(found);
      const logins = tx
        .select({ accountId: localLogin.accountId })
        .from(localLogin)
        .where(or(eq(localLogin.accountId, accountId), eq(localLogin.loginName, loginName)))
        .all();
      if (logins.length > 0) return whyNoFirstPassword(accountId, logins);
      const now = this.clock.now();
      tx.insert(localLogin).values({ accountId, loginName, passwordHash }).run();
      endSessions(tx, accountId);
      endLinks(tx, accountId, { hasNewPassword: true });
      record(tx, entry, now);
      addSession(tx, begins, now);
      return 'added';
    });
  }
}

type Who = Omit<ServicePerson, 'loginName'>;

const isWho = ({ issuer, subject }: Who) =>
  and(eq(identity.issuer, issuer), eq(identity.subject, subject));

const wasWho = ({ issuer, subject }: Who) =>
  and(eq(disconnectedIdentity.issuer, issuer), eq(disconnectedIdentity.subject, subject));

const isOfAccount = (accountId: AccountId, issuer: string) =>
  and(eq(identity.accountId, accountId), eq(identity.issuer, issuer));

/** With whom of this service the account is connected. */
function ofAccount(tx: Transaction, accountId: AccountId, issuer: string) {
  return tx
    .select({ subject: identity.subject })
    .from(identity)
    .where(isOfAccount(accountId, issuer))
    .get();
}

function findKnown(
  tx: Transaction,
  person: Who,
  ways: WaysToSignIn,
): KnownServiceAccount | undefined {
  const row = tx
    .select({ account, identity, login: localLogin.accountId })
    .from(identity)
    .innerJoin(account, eq(account.id, identity.accountId))
    .leftJoin(localLogin, eq(localLogin.accountId, identity.accountId))
    .where(isWho(person))
    .get();
  return (
    row && {
      account: toAccount(row.account),
      address: toAddress(row.identity),
      hasPassword: row.login !== null,
      isLastAdmin: isLastAdmin(tx, toAccount(row.account).id, ways),
    }
  );
}

function lookFor(tx: Transaction, person: ServicePerson, ways: WaysToSignIn): FoundForService {
  const known = findKnown(tx, person, ways);
  const all = tx.select({ id: account.id, email: account.email }).from(account).all();
  const isAddressTaken = isTaken(person.loginName, all, known?.account.id);
  const was = tx
    .select({ accountId: disconnectedIdentity.accountId })
    .from(disconnectedIdentity)
    .where(wasWho(person))
    .get();
  const disconnectedFrom = was && asAccountId(was.accountId);
  return { known, isAddressTaken, hasAdmin: hasAdmin(tx), disconnectedFrom };
}
