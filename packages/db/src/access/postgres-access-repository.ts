import type { AccessRepository, AccountId, PersonGrant, PersonId } from '@unlisted/core';
import { asAccountId } from '@unlisted/core';
import { and, eq } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import * as schema from '../schema/postgres.js';

export class PostgresAccessRepository implements AccessRepository {
  constructor(private readonly db: PostgresDatabase) {}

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
        permission: personPermission.permission,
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
    const permissions = rows.flatMap(({ permission }) => (permission !== null ? [permission] : []));
    return { right: grant.right, permissions };
  }

  async isActive(accountId: AccountId): Promise<boolean> {
    const { account } = schema;
    const [row] = await this.db
      .select({ status: account.status })
      .from(account)
      .where(eq(account.id, accountId));
    return row?.status === 'active';
  }
}
