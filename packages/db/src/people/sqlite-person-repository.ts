import type {
  AccountId,
  Consent,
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
} from '@unlisted/core';
import { UnreadablePersonError, asPersonId } from '@unlisted/core';
import { and, eq, gt, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import { SqliteQueryError } from '../sqlite-errors.js';
import {
  addedConsent,
  addedPerson,
  changedProfile,
  changedSettings,
  lastConsent,
  nextAfter,
  replacedPerson,
  sameAsAnother,
  toConsent,
  toListed,
  toPerson,
} from './person-row.js';

const { consent, person, personAccess } = schema;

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

export class SqlitePersonRepository implements PersonRepository {
  constructor(private readonly db: Database) {}

  add(added: NewPerson): Promise<PersonId> {
    return this.alone((tx) => {
      const same = sameOf(tx, added.owner, added.id, added.profile);
      if (same !== undefined) return same;
      const row = addedPerson(added);
      tx.insert(person).values(row).run();
      addIfGiven(tx, added.id, row.profileVersion, added.consent);
      return added.id;
    });
  }

  find(personId: PersonId): Promise<Person | undefined> {
    return answered(() => findPerson(this.db, personId));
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

  changeProfile(
    personId: PersonId,
    basedOn: number,
    { profile, consent: given, owner }: ProfileChange,
  ): Promise<ProfileSaved> {
    return this.alone((tx) => {
      const same = sameOf(tx, owner, personId, profile);
      if (same !== undefined) return { sameAs: same };
      const version = nextAfter([basedOn, ...ofConsents(tx, personId, consent.profileVersion)]);
      const { changes } = tx
        .update(person)
        .set(changedProfile(version, profile))
        .where(and(eq(person.id, personId), eq(person.profileVersion, basedOn)))
        .run();
      if (changes === 0) return 'not-current';
      addIfGiven(tx, personId, version, given);
      return 'saved';
    });
  }

  replaceUnreadable(
    personId: PersonId,
    { profile, consent: given, owner }: ProfileChange,
  ): Promise<ProfileSaved> {
    return this.alone((tx) => {
      const same = sameOf(tx, owner, personId, profile);
      if (same !== undefined) return { sameAs: same };
      if (isReadable(tx, personId)) return 'not-current';
      const own = tx
        .select({ version: sql<unknown>`${person.profileVersion}` })
        .from(person)
        .where(eq(person.id, personId))
        .get();
      const version = nextAfter([
        own?.version,
        ...ofConsents(tx, personId, consent.profileVersion),
      ]);
      tx.update(person).set(replacedPerson(version, profile)).where(eq(person.id, personId)).run();
      addIfGiven(tx, personId, version, given);
      return 'saved';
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
      addIfGiven(tx, personId, basedOn, given);
      return true;
    });
  }

  listConsents(personId: PersonId): Promise<readonly Consent[]> {
    return answered(() =>
      namingDamage(personId, () =>
        this.db
          .select()
          .from(consent)
          .where(eq(consent.personId, personId))
          .orderBy(consent.number)
          .all(),
      ).map(toConsent),
    );
  }

  async listWithoutFolder(): Promise<readonly PersonId[]> {
    const rows = await this.db
      .select({ id: person.id })
      .from(person)
      .where(and(isNull(person.folderMadeAt), sql`typeof(${person.id}) = 'text'`))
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
    return answered(() => this.db.transaction(work, { behavior: 'immediate' }));
  }
}

type Database = BetterSQLite3Database<typeof schema>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** The driver answers at once. What it throws in here becomes a rejection, as in every other method. */
const answered = <Result>(work: () => Result): Promise<Result> =>
  new Promise((resolve) => {
    resolve(work());
  });

function findPerson(db: Pick<Database, 'select'>, personId: PersonId): Person | undefined {
  const row = namingDamage(personId, () =>
    db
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
      .where(eq(person.id, personId))
      .get(),
  );
  return row === undefined ? undefined : toPerson(row.person, row.consent);
}

/** Tells a damaged value from a database that does not answer: only the first has a column and no code. */
function namingDamage<Result>(personId: PersonId, read: () => Result): Result {
  try {
    return read();
  } catch (cause) {
    if (!(cause instanceof SqliteQueryError)) throw cause;
    const { code, table, column } = cause;
    if (code !== undefined || table === undefined || column === undefined) throw cause;
    throw new UnreadablePersonError(personId, `${table}.${column}`, { cause });
  }
}

/** Also of somebody who is not there: nothing is damaged. */
function isReadable(tx: Transaction, personId: PersonId): boolean {
  try {
    findPerson(tx, personId);
    return true;
  } catch (error) {
    // Whoever asked has just seen this error, and logged it.
    if (error instanceof UnreadablePersonError) return false;
    throw error;
  }
}

function sameOf(
  tx: Transaction,
  owner: AccountId | undefined,
  personId: PersonId,
  profile: PersonProfile,
): PersonId | undefined {
  if (owner === undefined) return undefined;
  const own = tx.select(NAMES).from(person).where(eq(person.ownerAccountId, owner)).all();
  return sameAsAnother(own, personId, profile);
}

function addIfGiven(
  tx: Transaction,
  personId: PersonId,
  profileVersion: number,
  given: NewConsent | undefined,
): void {
  if (given === undefined) return;
  const number = nextAfter(ofConsents(tx, personId, consent.number));
  tx.insert(consent)
    .values(addedConsent(personId, number, profileVersion, given))
    .run();
}

/** What a column holds in each consent of the person, as it is stored. */
const ofConsents = (
  tx: Transaction,
  personId: PersonId,
  column: typeof consent.number | typeof consent.profileVersion,
): readonly unknown[] =>
  tx
    .select({ stored: sql<unknown>`${column}` })
    .from(consent)
    .where(eq(consent.personId, personId))
    .all()
    .map(({ stored }) => stored);
