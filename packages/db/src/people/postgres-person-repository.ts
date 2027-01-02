import type {
  AccountId,
  ListedPeople,
  NewConsent,
  NewPerson,
  Person,
  PersonId,
  PersonProfile,
  PersonRepository,
  PersonSettings,
  ProfileChange,
  ProfileSaved,
  Reach,
  RecordedConsent,
  TakenBack,
} from '@unlisted/core';
import { UnreadablePersonError, asPersonId } from '@unlisted/core';
import { and, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import * as schema from '../schema/postgres.js';
import {
  addedConsent,
  addedPerson,
  addedTakenBack,
  changedProfile,
  changedSettings,
  isTakenBack,
  lastConsent,
  nextAfter,
  numberThatCounts,
  replacedPerson,
  sameAsAnother,
  toListed,
  toPerson,
  toRecorded,
  SET_UP,
} from './person-row.js';

const { account, consent, consentTakenBack, person, personAccess } = schema;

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
  workContacts: person.workContacts,
  status: person.status,
  sendsByHand: person.sendsByHand,
};
/** As they are stored, whatever that is. See `sameAsAnother`. */
const NAMES = {
  id: sql<unknown>`${person.id}`,
  fullName: sql<unknown>`${person.fullName}`,
  email: sql<unknown>`${person.email}`,
};
/** As they are stored, too. See `toListed`. */
const LISTED = {
  id: sql<unknown>`${person.id}`,
  owner: sql<unknown>`${person.ownerAccountId}`,
  right: sql<unknown>`${personAccess.rights}`,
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

  async listFor(accountId: AccountId): Promise<ListedPeople> {
    // As text, so that bytes that spell the same are found, and can be left out with a word.
    const rows = await this.db
      .select(LISTED)
      .from(person)
      .leftJoin(
        personAccess,
        and(
          eq(personAccess.personId, sql`cast(${person.id} as text)`),
          eq(personAccess.accountId, accountId),
        ),
      )
      .where(
        or(
          eq(sql`cast(${person.ownerAccountId} as text)`, accountId),
          isNotNull(personAccess.accountId),
        ),
      )
      .orderBy(person.id);
    return toListed(rows, accountId);
  }

  async changeProfile(
    personId: PersonId,
    basedOn: number,
    { profile, consent: given, owner }: ProfileChange,
  ): Promise<ProfileSaved> {
    return this.db.transaction(async (tx) => {
      const same = await sameOf(tx, owner, personId, profile);
      if (same !== undefined) return { sameAs: same };
      // The lock comes first, and lasts until the end. So nobody else adds a consent in between, and
      // consents of one person are numbered one after the other.
      if (!(await lockIfCurrent(tx, personId, basedOn))) return 'not-current';
      const versions = await otherVersions(tx, personId);
      const version = nextAfter([basedOn, ...versions]);
      await tx.update(person).set(changedProfile(version, profile)).where(eq(person.id, personId));
      await addIfGiven(tx, personId, version, given);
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
      const [own] = await tx
        .select({ version: person.profileVersion })
        .from(person)
        .where(eq(person.id, personId))
        .for('no key update');
      if (await isReadable(tx, personId)) return 'not-current';
      const versions = await otherVersions(tx, personId);
      const version = nextAfter([own?.version, ...versions]);
      await tx.update(person).set(replacedPerson(version, profile)).where(eq(person.id, personId));
      await addIfGiven(tx, personId, version, given);
      return 'saved';
    }, COMMITTED);
  }

  async changeSettings(
    personId: PersonId,
    settings: Partial<PersonSettings>,
    basedOn?: number,
    countedFrom?: Reach,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const updated = await tx
        .update(person)
        .set(changedSettings(settings))
        // When this waits for another change of the person, it looks at all of this again after it.
        .where(
          and(
            eq(person.id, personId),
            basedOn === undefined ? undefined : eq(person.profileVersion, basedOn),
            countedFrom && eq(person.startingSet, countedFrom.startingSet),
            countedFrom && eq(person.workContacts, countedFrom.workContacts),
          ),
        )
        .returning({ id: person.id });
      return updated.length > 0;
    }, COMMITTED);
  }

  async putInPlace(personId: PersonId, basedOn: number, place: string): Promise<boolean> {
    const updated = await this.db
      .update(person)
      .set({ jurisdiction: place })
      .where(and(eq(person.id, personId), eq(person.profileVersion, basedOn)))
      .returning({ id: person.id });
    return updated.length > 0;
  }

  async noteSetUpFinished(personId: PersonId): Promise<boolean> {
    const updated = await this.db
      .update(person)
      .set({ status: SET_UP })
      .where(eq(person.id, personId))
      .returning({ id: person.id });
    return updated.length > 0;
  }

  async rememberByHand(personId: PersonId, sendsByHand: boolean): Promise<boolean> {
    const changed = await this.db
      .update(person)
      .set({ sendsByHand })
      .where(and(eq(person.id, personId), ne(person.sendsByHand, sendsByHand)))
      .returning({ id: person.id });
    return changed.length > 0;
  }

  async addConsent(personId: PersonId, basedOn: number, given: NewConsent): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      // The lock keeps the details as they are until the consent to them is saved.
      if (basedOn <= 0 || !(await lockIfCurrent(tx, personId, basedOn))) return false;
      await addIfGiven(tx, personId, basedOn, given);
      return true;
    }, COMMITTED);
  }

  async takeBackConsent(personId: PersonId, takenBack: TakenBack): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      // The lock comes first, so that this ends the consent that counts once nobody else changes it.
      await tx
        .select({ id: person.id })
        .from(person)
        .where(eq(person.id, personId))
        .for('no key update');
      const found = await findRow(tx, personId);
      const number = found === undefined ? undefined : numberThatCounts(found);
      if (found === undefined || number === undefined) return false;
      await tx.insert(consentTakenBack).values(addedTakenBack(personId, number, takenBack));
      const versions = await otherVersions(tx, personId);
      const profileVersion = nextAfter([found.person.profileVersion, ...versions]);
      await tx.update(person).set({ profileVersion }).where(eq(person.id, personId));
      return true;
    }, COMMITTED);
  }

  async listConsents(personId: PersonId): Promise<readonly RecordedConsent[]> {
    const rows = await this.db
      .select({ consent, takenBack: consentTakenBack })
      .from(consent)
      // Also what says that one was taken back that is not there, because then one is wrong.
      .fullJoin(
        consentTakenBack,
        and(
          eq(consentTakenBack.personId, consent.personId),
          eq(consentTakenBack.number, consent.number),
        ),
      )
      .where(or(eq(consent.personId, personId), eq(consentTakenBack.personId, personId)))
      .orderBy(consent.number);
    return toRecorded(personId, rows);
  }

  async listWithoutFolder(): Promise<readonly PersonId[]> {
    const rows = await this.db
      .select({ id: person.id })
      .from(person)
      .where(isNull(person.folderMadeAt))
      .orderBy(person.id);
    return rows.map(({ id }) => asPersonId(id));
  }

  async listWithFolder(): ReturnType<PersonRepository['listWithFolder']> {
    const rows = await this.db
      .select({ id: person.id, displayName: person.displayName })
      .from(person)
      .where(isNotNull(person.folderMadeAt))
      .orderBy(person.id);
    return rows.map(({ id, displayName }) => ({ id: asPersonId(id), displayName }));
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
  const found = await findRow(db, personId);
  return found === undefined ? undefined : toPerson(found);
}

type FoundRow = Parameters<typeof toPerson>[0];

async function findRow(
  db: Pick<PostgresDatabase, 'select'>,
  personId: PersonId,
): Promise<FoundRow | undefined> {
  const [found] = await db
    .select({ person: READ, consent, isTakenBack })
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
  return found;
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
  // Also none that a record of one that was taken back names, so that this one never does.
  const ended = await tx
    .select({ number: consentTakenBack.number })
    .from(consentTakenBack)
    .where(eq(consentTakenBack.personId, personId));
  const number = nextAfter([
    ...(await ofConsents(tx, personId, consent.number)),
    ...ended.map((row) => row.number),
  ]);
  await tx.insert(consent).values(addedConsent(personId, number, profileVersion, given));
}

/** What a column holds in each consent of the person. */
async function ofConsents(
  tx: Transaction,
  personId: PersonId,
  column: typeof consent.number | typeof consent.profileVersion,
): Promise<readonly number[]> {
  const rows = await tx
    .select({ stored: column })
    .from(consent)
    .where(eq(consent.personId, personId));
  return rows.map(({ stored }) => stored);
}

/** Every version of the details that is kept beside the person's own: with a consent, or for the folder. */
async function otherVersions(tx: Transaction, personId: PersonId): Promise<readonly unknown[]> {
  const inFolder = await tx
    .select({ stored: person.folderProfileVersion })
    .from(person)
    .where(eq(person.id, personId));
  return [
    ...(await ofConsents(tx, personId, consent.profileVersion)),
    ...inFolder.map(({ stored }) => stored),
  ];
}

/** Whether the details have this version. Then nobody else changes the person until the end. */
async function lockIfCurrent(
  tx: Transaction,
  personId: PersonId,
  profileVersion: number,
): Promise<boolean> {
  const current = await tx
    .select({ id: person.id })
    .from(person)
    .where(and(eq(person.id, personId), eq(person.profileVersion, profileVersion)))
    .for('no key update');
  return current.length > 0;
}
