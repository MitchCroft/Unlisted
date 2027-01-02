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
import type { PostgresDatabase } from '../postgres.js';
import {
  account,
  disconnectedIdentity,
  identity,
  localLogin,
  session,
} from '../schema/postgres.js';
import { answeredValues, heardSince } from '../sessions/session-row.js';
import { addSession, isAskedWith } from '../sessions/postgres-session-steps.js';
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
  endLinks,
  endSessions,
  findProven,
  hold,
  inTurn,
  hasAdmin,
  adminsWhoCanSignIn,
  isLastAdmin,
  record,
  type Transaction,
} from './postgres-account-steps.js';

export class PostgresServiceAccountRepository implements ServiceAccountRepository {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly clock: Clock,
  ) {}

  signIn<Answer>(
    person: ServicePerson,
    ways: WaysToSignIn,
    decide: (found: FoundForService) => ServiceSignInStep<Answer>,
  ): Promise<Answer> {
    return inTurn(this.db, async (tx) => {
      const found = await lookFor(tx, person, ways);
      const step = decide(found);
      const now = this.clock.now();
      if (step.add !== undefined) {
        await tx.insert(account).values(addedServiceAccount(step.add, now));
        await tx.insert(identity).values(addedIdentity(step.add, person));
      }
      if (found.known !== undefined) {
        const { id } = found.known.account;
        const changed = changedValues(step);
        if (changed.account !== undefined) {
          await tx
            .update(account)
            .set({ ...changed.account, updatedAt: now })
            .where(eq(account.id, id));
          await endLinks(tx, id, step);
        }
        if (changed.identity !== undefined) {
          await tx.update(identity).set(changed.identity).where(isWho(person));
        }
        if (step.endsSessions === true) await endSessions(tx, id);
      }
      for (const entry of step.entries ?? []) await record(tx, entry, now);
      if (step.session !== undefined) {
        await hold(tx, step.session.session.accountId);
        await addSession(tx, step.session, now);
      }
      return step.answer;
    });
  }

  takeAnswer<Answer>(
    answer: AnswerForSession,
    person: Who,
    ways: WaysToSignIn,
    decide: (found: FoundForAnswer) => ServiceAnswerStep<Answer>,
  ): Promise<Answer | undefined> {
    return inTurn(this.db, async (tx) => {
      const { accountId } = answer;
      // The account first, as everywhere, and then its session. So nothing else can ask in the meantime.
      await hold(tx, accountId);
      const asked = await tx
        .select({ tokenHash: session.tokenHash })
        .from(session)
        .where(and(isAskedWith(answer), eq(session.accountId, accountId)))
        .for('update');
      if (asked.length === 0) return undefined;
      const known = await findKnown(tx, person, ways);
      const time = sql`${session.askedAt.mapToDriverValue(answer.askedAt)}::timestamptz`;
      const newer = await tx
        .select({ tokenHash: session.tokenHash })
        .from(session)
        .where(heardSince(answer, time))
        .limit(1);
      const step = decide({
        known: known?.account.id === accountId ? known : undefined,
        hasNewerAnswer: newer.length > 0,
      });
      const now = this.clock.now();
      const changed = changedValues(step);
      if (known !== undefined && changed.account !== undefined) {
        await tx
          .update(account)
          .set({ ...changed.account, updatedAt: now })
          .where(eq(account.id, accountId));
        await endLinks(tx, accountId, step);
      }
      const values = answeredValues(answer, step.vouches, now);
      if (values !== undefined) {
        await tx.update(session).set(values).where(isAskedWith(answer));
      }
      if (step.endsSessions === true) await endSessions(tx, accountId);
      for (const entry of step.entries ?? []) await record(tx, entry, now);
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
    return inTurn(this.db, async (tx) => {
      const found = await findProven(tx, proven);
      if (found === undefined) return undefined;
      const { accountId } = proven;
      const own = await ofAccount(tx, accountId, person.issuer);
      const [holder] = await tx
        .select({ accountId: identity.accountId })
        .from(identity)
        .where(isWho(person));
      const admins = await adminsWhoCanSignIn(tx, ways);
      const step = decide({
        account: found,
        connectedWith: own?.subject,
        isPersonTaken: holder !== undefined && holder.accountId !== accountId,
        isOnlyAdmin: admins.every((id) => id === accountId),
      });
      const now = this.clock.now();
      if (step.connect !== undefined) {
        await tx.insert(identity).values(addedIdentity({ id: accountId, ...step.connect }, person));
        await tx.delete(disconnectedIdentity).where(wasWho(person));
      }
      if (step.role !== undefined) {
        await tx
          .update(account)
          .set({ role: step.role, updatedAt: now })
          .where(eq(account.id, accountId));
      }
      await endLinks(tx, accountId, {
        role: step.role,
        isConnected: step.connect !== undefined,
      });
      for (const entry of step.entries ?? []) await record(tx, entry, now);
      if (step.session !== undefined) {
        await hold(tx, accountId);
        await addSession(tx, step.session, now);
      }
      return step.answer;
    });
  }

  disconnect({ issuer, proven, entry, session: begins }: Disconnect): Promise<Disconnected> {
    return inTurn(this.db, async (tx) => {
      if ((await findProven(tx, proven)) === undefined) return 'not-proven';
      const { accountId } = proven;
      const own = await ofAccount(tx, accountId, issuer);
      if (own === undefined) return 'not-connected';
      const now = this.clock.now();
      await tx.delete(identity).where(isOfAccount(accountId, issuer));
      await tx.insert(disconnectedIdentity).values({ issuer, subject: own.subject, accountId });
      await hold(tx, accountId);
      await tx
        .delete(session)
        .where(and(eq(session.accountId, accountId), eq(session.method, 'service')));
      await record(tx, entry, now);
      if (begins !== undefined) await addSession(tx, begins, now);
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
    return inTurn(this.db, async (tx) => {
      const { accountId, person, passwordHash, entry, session: begins } = first;
      const [theirs] = await tx
        .select({ account })
        .from(identity)
        .innerJoin(account, eq(account.id, identity.accountId))
        .where(and(isWho(person), eq(identity.accountId, accountId)));
      const found = theirs && toAccount(theirs.account);
      if (found?.status !== 'active') return 'not-theirs';
      const loginName = signsInWith(found);
      const logins = await tx
        .select({ accountId: localLogin.accountId })
        .from(localLogin)
        .where(or(eq(localLogin.accountId, accountId), eq(localLogin.loginName, loginName)));
      if (logins.length > 0) return whyNoFirstPassword(accountId, logins);
      const now = this.clock.now();
      await tx.insert(localLogin).values({ accountId, loginName, passwordHash });
      await endSessions(tx, accountId);
      await endLinks(tx, accountId, { hasNewPassword: true });
      await record(tx, entry, now);
      await addSession(tx, begins, now);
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
async function ofAccount(tx: Transaction, accountId: AccountId, issuer: string) {
  const [row] = await tx
    .select({ subject: identity.subject })
    .from(identity)
    .where(isOfAccount(accountId, issuer));
  return row;
}

async function findKnown(
  tx: Transaction,
  person: Who,
  ways: WaysToSignIn,
): Promise<KnownServiceAccount | undefined> {
  const [row] = await tx
    .select({ account, identity, login: localLogin.accountId })
    .from(identity)
    .innerJoin(account, eq(account.id, identity.accountId))
    .leftJoin(localLogin, eq(localLogin.accountId, identity.accountId))
    .where(isWho(person));
  return (
    row && {
      account: toAccount(row.account),
      address: toAddress(row.identity),
      hasPassword: row.login !== null,
      isLastAdmin: await isLastAdmin(tx, toAccount(row.account).id, ways),
    }
  );
}

async function lookFor(
  tx: Transaction,
  person: ServicePerson,
  ways: WaysToSignIn,
): Promise<FoundForService> {
  const known = await findKnown(tx, person, ways);
  const all = await tx.select({ id: account.id, email: account.email }).from(account);
  const isAddressTaken = isTaken(person.loginName, all, known?.account.id);
  const [was] = await tx
    .select({ accountId: disconnectedIdentity.accountId })
    .from(disconnectedIdentity)
    .where(wasWho(person));
  const disconnectedFrom = was && asAccountId(was.accountId);
  return { known, isAddressTaken, hasAdmin: await hasAdmin(tx), disconnectedFrom };
}
