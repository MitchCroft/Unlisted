import type { AccessRepository, AccountId, PersonId, PersonRight } from '@unlisted/core';
import { asAccountId } from '@unlisted/core';
import { and, eq } from 'drizzle-orm';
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

  async findGrant(personId: PersonId, accountId: AccountId): Promise<PersonRight | undefined> {
    const { personAccess } = schema;
    const [row] = await this.db
      .select({ rights: personAccess.rights })
      .from(personAccess)
      .where(and(eq(personAccess.personId, personId), eq(personAccess.accountId, accountId)));
    return row?.rights;
  }
}
