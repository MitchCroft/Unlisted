import type {
  AnswerForSession,
  Clock,
  FoundForAnswer,
  FoundForService,
  KnownServiceAccount,
  ServiceAccountRepository,
  ServiceAnswerStep,
  ServicePerson,
  ServiceSignInStep,
  WaysToSignIn,
} from '@unlisted/core';
import { and, eq, sql } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import { account, identity, localLogin, session } from '../schema/postgres.js';
import { answeredValues, heardSince } from '../sessions/session-row.js';
import { addSession, isAskedWith } from '../sessions/postgres-session-steps.js';
import {
  addedAccount,
  addedIdentity,
  changedValues,
  isTaken,
  toAccount,
  toAddress,
} from './account-row.js';
import {
  endSessions,
  hold,
  inTurn,
  hasAdmin,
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
        const { address, ...added } = step.add;
        await tx.insert(account).values(addedAccount({ ...added, email: address.email }, now));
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
}

type Who = Omit<ServicePerson, 'loginName'>;

const isWho = ({ issuer, subject }: Who) =>
  and(eq(identity.issuer, issuer), eq(identity.subject, subject));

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
  return { known, isAddressTaken, hasAdmin: await hasAdmin(tx) };
}
