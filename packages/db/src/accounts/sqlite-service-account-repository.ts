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
import { account, identity, localLogin, session } from '../schema/sqlite.js';
import { answeredValues, heardSince } from '../sessions/session-row.js';
import { addSession, isAskedWith } from '../sessions/sqlite-session-steps.js';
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
      }
      const values = answeredValues(answer, step.vouches, now);
      if (values !== undefined) tx.update(session).set(values).where(isAskedWith(answer)).run();
      if (step.endsSessions === true) endSessions(tx, accountId);
      for (const entry of step.entries ?? []) record(tx, entry, now);
      return step.answer;
    });
  }
}

type Who = Omit<ServicePerson, 'loginName'>;

const isWho = ({ issuer, subject }: Who) =>
  and(eq(identity.issuer, issuer), eq(identity.subject, subject));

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
  return { known, isAddressTaken, hasAdmin: hasAdmin(tx) };
}
