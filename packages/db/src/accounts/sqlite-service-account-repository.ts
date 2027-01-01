import type {
  Clock,
  FoundForService,
  ServiceAccountRepository,
  ServicePerson,
  ServiceSignInStep,
  WaysToSignIn,
} from '@unlisted/core';
import { and, eq } from 'drizzle-orm';
import { account, identity, localLogin } from '../schema/sqlite.js';
import { addSession } from '../sessions/sqlite-session-steps.js';
import {
  addedAccount,
  addedIdentity,
  changedValues,
  isTaken,
  toAccount,
  toAddress,
} from './account-row.js';
import {
  alone,
  endSessions,
  hasAdmin,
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
        const { address, ...added } = step.add;
        tx.insert(account)
          .values(addedAccount({ ...added, email: address.email }, now))
          .run();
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
}

const isWho = ({ issuer, subject }: ServicePerson) =>
  and(eq(identity.issuer, issuer), eq(identity.subject, subject));

function lookFor(tx: Transaction, person: ServicePerson, ways: WaysToSignIn): FoundForService {
  const row = tx
    .select({ account, identity, login: localLogin.accountId })
    .from(identity)
    .innerJoin(account, eq(account.id, identity.accountId))
    .leftJoin(localLogin, eq(localLogin.accountId, identity.accountId))
    .where(isWho(person))
    .get();
  const known = row && {
    account: toAccount(row.account),
    address: toAddress(row.identity),
    hasPassword: row.login !== null,
    isLastAdmin: isLastAdmin(tx, toAccount(row.account).id, ways),
  };
  const all = tx.select({ id: account.id, email: account.email }).from(account).all();
  const isAddressTaken = isTaken(person.loginName, all, known?.account.id);
  return { known, isAddressTaken, hasAdmin: hasAdmin(tx) };
}
