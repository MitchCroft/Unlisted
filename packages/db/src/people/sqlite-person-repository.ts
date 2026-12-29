import type {
  AccountId,
  Consent,
  NewConsent,
  NewPerson,
  Person,
  PersonId,
  PersonProfile,
  PersonRepository,
  PersonSettings,
} from '@unlisted/core';
import { asPersonId } from '@unlisted/core';
import { and, eq, exists, gt, isNull, or } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import {
  addedConsent,
  addedPerson,
  changedProfile,
  changedSettings,
  lastConsent,
  samePerson,
  toConsent,
  toPerson,
} from './person-row.js';

const { consent, person, personAccess } = schema;

export class SqlitePersonRepository implements PersonRepository {
  constructor(private readonly db: Database) {}

  add(added: NewPerson): Promise<PersonId> {
    return this.alone((tx) => {
      const own = tx
        .select({ id: person.id, fullName: person.fullName, email: person.email })
        .from(person)
        .where(eq(person.ownerAccountId, added.owner))
        .all();
      const same = samePerson(own, added.profile);
      if (same !== undefined && same !== added.id) return same;
      const row = addedPerson(added);
      tx.insert(person).values(row).run();
      if (added.consent !== undefined) {
        tx.insert(consent)
          .values(addedConsent(added.id, row.profileVersion, added.consent))
          .run();
      }
      return added.id;
    });
  }

  async find(personId: PersonId): Promise<Person | undefined> {
    const [row] = await this.db
      .select()
      .from(person)
      .leftJoin(
        consent,
        and(
          eq(consent.personId, person.id),
          eq(consent.profileVersion, person.profileVersion),
          eq(consent.number, lastConsent),
        ),
      )
      .where(eq(person.id, personId));
    return row === undefined ? undefined : toPerson(row.person, row.consent);
  }

  async listFor(accountId: AccountId): Promise<readonly PersonId[]> {
    const granted = this.db
      .select()
      .from(personAccess)
      .where(and(eq(personAccess.personId, person.id), eq(personAccess.accountId, accountId)));
    const rows = await this.db
      .select({ id: person.id })
      .from(person)
      .where(or(eq(person.ownerAccountId, accountId), exists(granted)))
      .orderBy(person.id);
    return rows.map(({ id }) => asPersonId(id));
  }

  changeProfile(
    personId: PersonId,
    basedOn: number,
    profile: PersonProfile,
    given: NewConsent | undefined,
  ): Promise<boolean> {
    return this.alone((tx) => {
      const changed = changedProfile(basedOn, profile);
      const { changes } = tx
        .update(person)
        .set(changed)
        .where(and(eq(person.id, personId), eq(person.profileVersion, basedOn)))
        .run();
      if (changes === 0) return false;
      if (given !== undefined) {
        tx.insert(consent)
          .values(addedConsent(personId, changed.profileVersion, given))
          .run();
      }
      return true;
    });
  }

  async changeSettings(personId: PersonId, settings: Partial<PersonSettings>): Promise<boolean> {
    const { changes } = await this.db
      .update(person)
      .set(changedSettings(settings))
      .where(eq(person.id, personId));
    return changes > 0;
  }

  addConsent(personId: PersonId, basedOn: number, given: NewConsent): Promise<boolean> {
    return this.alone((tx) => {
      const current = tx
        .select({ id: person.id })
        .from(person)
        .where(
          and(
            eq(person.id, personId),
            eq(person.profileVersion, basedOn),
            gt(person.profileVersion, 0),
          ),
        )
        .get();
      if (current === undefined) return false;
      tx.insert(consent)
        .values(addedConsent(personId, basedOn, given))
        .run();
      return true;
    });
  }

  async listConsents(personId: PersonId): Promise<readonly Consent[]> {
    const rows = await this.db
      .select()
      .from(consent)
      .where(eq(consent.personId, personId))
      .orderBy(consent.number);
    return rows.map(toConsent);
  }

  async listWithoutFolder(): Promise<readonly PersonId[]> {
    const rows = await this.db
      .select({ id: person.id })
      .from(person)
      .where(isNull(person.folderMadeAt))
      .orderBy(person.id);
    return rows.map(({ id }) => asPersonId(id));
  }

  async removeWithoutFolder(personId: PersonId): Promise<boolean> {
    // One statement, so a folder that is recorded at the same moment keeps the person.
    await this.db.delete(person).where(and(eq(person.id, personId), isNull(person.folderMadeAt)));
    const left = await this.db
      .select({ id: person.id })
      .from(person)
      .where(eq(person.id, personId));
    return left.length === 0;
  }
  /** While `work` goes on, no other process can write, so what it has read stays true. */
  private alone<Result>(work: (tx: Transaction) => Result): Promise<Result> {
    // The driver answers at once. What it throws in here becomes a rejection, as in every other method.
    return new Promise((resolve) => {
      resolve(this.db.transaction(work, { behavior: 'immediate' }));
    });
  }
}

type Database = BetterSQLite3Database<typeof schema>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
