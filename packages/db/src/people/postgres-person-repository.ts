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
  ProfileChange,
  ProfileSaved,
} from '@unlisted/core';
import { UnreadablePersonError, asPersonId } from '@unlisted/core';
import { and, eq, exists, gt, isNull, or, sql } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import * as schema from '../schema/postgres.js';
import {
  addedConsent,
  addedPerson,
  changedProfile,
  changedSettings,
  lastConsent,
  replacedPerson,
  sameAsAnother,
  toConsent,
  toPerson,
} from './person-row.js';

const { account, consent, person, personAccess } = schema;

/** Only what `toPerson` needs, so that nothing else can make a person unreadable. */
const READ = {
  id: person.id,
  displayName: person.displayName,
  fullName: person.fullName,
  email: person.email,
  otherEmails: person.otherEmails,
  replyOnly: person.replyOnly,
  city: person.city,
  region: person.region,
  country: person.country,
  jurisdiction: person.jurisdiction,
  profileVersion: person.profileVersion,
  startingSet: person.startingSet,
};
/** As they are stored, whatever that is. See `sameAsAnother`. */
const NAMES = {
  id: person.id,
  fullName: sql<unknown>`${person.fullName}`,
  email: sql<unknown>`${person.email}`,
};

/**
 * Each statement sees what was committed before it, whatever the server's own setting is. The methods
 * rely on this after they waited for a lock.
 */
const COMMITTED = { isolationLevel: 'read committed' } as const;

export class PostgresPersonRepository implements PersonRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async add(added: NewPerson): Promise<PersonId> {
    return this.db.transaction(async (tx) => {
      const same = await sameOf(tx, added.owner, added.id, added.profile);
      if (same !== undefined) return same;
      const row = addedPerson(added);
      await tx.insert(person).values(row);
      await addIfGiven(tx, added.id, row.profileVersion, added.consent);
      return added.id;
    }, COMMITTED);
  }

  find(personId: PersonId): Promise<Person | undefined> {
    return findPerson(this.db, personId);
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

  async changeProfile(
    personId: PersonId,
    basedOn: number,
    { profile, consent: given, owner }: ProfileChange,
  ): Promise<ProfileSaved> {
    return this.db.transaction(async (tx) => {
      const same = await sameOf(tx, owner, personId, profile);
      if (same !== undefined) return { sameAs: same };
      const changed = changedProfile(basedOn, profile);
      // Locks the person until the end, so consents of one person are numbered one after the other.
      const updated = await tx
        .update(person)
        .set(changed)
        .where(and(eq(person.id, personId), eq(person.profileVersion, basedOn)))
        .returning({ id: person.id });
      if (updated.length === 0) return 'not-current';
      await addIfGiven(tx, personId, changed.profileVersion, given);
      return 'saved';
    }, COMMITTED);
  }

  async replaceUnreadable(
    personId: PersonId,
    { profile, consent: given, owner }: ProfileChange,
  ): Promise<ProfileSaved> {
    return this.db.transaction(async (tx) => {
      const same = await sameOf(tx, owner, personId, profile);
      if (same !== undefined) return { sameAs: same };
      // The lock comes first, so that the second of two sees what the first one entered.
      const own = await tx
        .select({ version: sql<unknown>`${person.profileVersion}` })
        .from(person)
        .where(eq(person.id, personId))
        .for('no key update');
      if (await isReadable(tx, personId)) return 'not-current';
      const consents = await tx
        .select({ version: sql<unknown>`${consent.profileVersion}` })
        .from(consent)
        .where(eq(consent.personId, personId));
      const versions = [...own, ...consents].map(({ version }) => version);
      const replaced = replacedPerson(versions, profile);
      await tx.update(person).set(replaced).where(eq(person.id, personId));
      await addIfGiven(tx, personId, replaced.profileVersion, given);
      return 'saved';
    }, COMMITTED);
  }

  async changeSettings(personId: PersonId, settings: Partial<PersonSettings>): Promise<boolean> {
    const updated = await this.db
      .update(person)
      .set(changedSettings(settings))
      .where(eq(person.id, personId))
      .returning({ id: person.id });
    return updated.length > 0;
  }

  async addConsent(personId: PersonId, basedOn: number, given: NewConsent): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      // The lock keeps the details as they are until the consent to them is saved.
      const current = await tx
        .select({ id: person.id })
        .from(person)
        .where(
          and(
            eq(person.id, personId),
            eq(person.profileVersion, basedOn),
            gt(person.profileVersion, 0),
          ),
        )
        .for('no key update');
      if (current.length === 0) return false;
      await tx.insert(consent).values(addedConsent(personId, basedOn, given));
      return true;
    }, COMMITTED);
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
}

type Transaction = Parameters<Parameters<PostgresDatabase['transaction']>[0]>[0];

async function findPerson(
  db: Pick<PostgresDatabase, 'select'>,
  personId: PersonId,
): Promise<Person | undefined> {
  const [row] = await db
    .select({ person: READ, consent })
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

/** Also of somebody who is not there: nothing is damaged. */
async function isReadable(tx: Transaction, personId: PersonId): Promise<boolean> {
  try {
    await findPerson(tx, personId);
    return true;
  } catch (error) {
    // Whoever asked has just seen this error, and logged it.
    if (error instanceof UnreadablePersonError) return false;
    throw error;
  }
}

async function sameOf(
  tx: Transaction,
  owner: AccountId | undefined,
  personId: PersonId,
  profile: PersonProfile,
): Promise<PersonId | undefined> {
  if (owner === undefined) return undefined;
  // Two requests of one account take turns, so the second one sees whom the first one saved.
  await tx
    .select({ id: account.id })
    .from(account)
    .where(eq(account.id, owner))
    .for('no key update');
  const own = await tx.select(NAMES).from(person).where(eq(person.ownerAccountId, owner));
  return sameAsAnother(own, personId, profile);
}

async function addIfGiven(
  tx: Transaction,
  personId: PersonId,
  profileVersion: number,
  given: NewConsent | undefined,
): Promise<void> {
  if (given === undefined) return;
  await tx.insert(consent).values(addedConsent(personId, profileVersion, given));
}
