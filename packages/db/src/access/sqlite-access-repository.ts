import type { AccessRepository, AccountId, PersonGrant, PersonId } from '@unlisted/core';
import { asAccountId } from '@unlisted/core';
import { and, eq, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';

export class SqliteAccessRepository implements AccessRepository {
  constructor(private readonly db: BetterSQLite3Database<typeof schema>) {}

  async findOwner(personId: PersonId): Promise<AccountId | undefined> {
    const [row] = await this.db
      .select({ owner: schema.person.ownerAccountId })
      .from(schema.person)
      .where(eq(schema.person.id, personId));
    return row === undefined ? undefined : asAccountId(row.owner);
  }

  async findGrant(personId: PersonId, accountId: AccountId): Promise<PersonGrant | undefined> {
    const { personAccess, personPermission } = schema;
    const rows = await this.db
      .select({
        right: personAccess.rights,
        // As it is stored: a damaged permission gives nothing, and takes nothing of the right.
        permission: sql<unknown>`${personPermission.permission}`,
      })
      .from(personAccess)
      .leftJoin(
        personPermission,
        and(
          eq(personPermission.personId, personAccess.personId),
          eq(personPermission.accountId, personAccess.accountId),
        ),
      )
      .where(and(eq(personAccess.personId, personId), eq(personAccess.accountId, accountId)));
    const [grant] = rows;
    if (grant === undefined) return undefined;
    const permissions = rows.flatMap(({ permission }) =>
      typeof permission === 'string' ? [permission] : [],
    );
    return { right: grant.right, permissions };
  }

  async isActive(accountId: AccountId): Promise<boolean> {
    const { account } = schema;
    const [row] = await this.db
      // As it is stored, so that damage is a no and not an error.
      .select({ status: sql<unknown>`${account.status}` })
      .from(account)
      .where(eq(account.id, accountId));
    return row?.status === 'active';
  }
}
