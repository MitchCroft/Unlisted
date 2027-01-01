import type {
  Clock,
  FoundForService,
  ServiceAccountRepository,
  ServicePerson,
  ServiceSignInStep,
  WaysToSignIn,
} from '@unlisted/core';
import { and, eq } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import { account, identity, localLogin } from '../schema/postgres.js';
import { addSession } from '../sessions/postgres-session-steps.js';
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
}

const isWho = ({ issuer, subject }: ServicePerson) =>
  and(eq(identity.issuer, issuer), eq(identity.subject, subject));

async function lookFor(
  tx: Transaction,
  person: ServicePerson,
  ways: WaysToSignIn,
): Promise<FoundForService> {
  const [row] = await tx
    .select({ account, identity, login: localLogin.accountId })
    .from(identity)
    .innerJoin(account, eq(account.id, identity.accountId))
    .leftJoin(localLogin, eq(localLogin.accountId, identity.accountId))
    .where(isWho(person));
  const known = row && {
    account: toAccount(row.account),
    address: toAddress(row.identity),
    hasPassword: row.login !== null,
    isLastAdmin: await isLastAdmin(tx, toAccount(row.account).id, ways),
  };
  const all = await tx.select({ id: account.id, email: account.email }).from(account);
  const isAddressTaken = isTaken(person.loginName, all, known?.account.id);
  return { known, isAddressTaken, hasAdmin: await hasAdmin(tx) };
}
