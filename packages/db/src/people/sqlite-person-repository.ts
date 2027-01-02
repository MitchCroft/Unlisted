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
import { and, eq, gt, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import { damagedPlace } from '../sqlite-errors.js';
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

const { consent, consentTakenBack, person, personAccess } = schema;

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
      const version = nextAfter([basedOn, ...otherVersions(tx, personId)]);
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
      const version = nextAfter([own?.version, ...otherVersions(tx, personId)]);
      tx.update(person).set(replacedPerson(version, profile)).where(eq(person.id, personId)).run();
      addIfGiven(tx, personId, version, given);
      return 'saved';
    });
  }

  async changeSettings(
    personId: PersonId,
    settings: Partial<PersonSettings>,
    basedOn?: number,
    countedFrom?: Reach,
  ): Promise<boolean> {
    const { changes } = await this.db
      .update(person)
      .set(changedSettings(settings))
      .where(
        and(
          eq(person.id, personId),
          basedOn === undefined ? undefined : eq(person.profileVersion, basedOn),
          countedFrom && eq(person.startingSet, countedFrom.startingSet),
          countedFrom && eq(person.workContacts, countedFrom.workContacts),
        ),
      );
    return changes > 0;
  }

  async putInPlace(personId: PersonId, basedOn: number, place: string): Promise<boolean> {
    const { changes } = await this.db
      .update(person)
      .set({ jurisdiction: place })
      .where(and(eq(person.id, personId), eq(person.profileVersion, basedOn)));
    return changes > 0;
  }

  async noteSetUpFinished(personId: PersonId): Promise<boolean> {
    const its = eq(person.id, personId);
    return (await this.db.update(person).set({ status: SET_UP }).where(its)).changes > 0;
  }

  async rememberByHand(personId: PersonId, sendsByHand: boolean): Promise<boolean> {
    const other = and(eq(person.id, personId), ne(person.sendsByHand, sendsByHand));
    return (await this.db.update(person).set({ sendsByHand }).where(other)).changes > 0;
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

  takeBackConsent(personId: PersonId, takenBack: TakenBack): Promise<boolean> {
    return this.alone((tx) => {
      const found = findRow(tx, personId);
      const number = found === undefined ? undefined : numberThatCounts(found);
      if (found === undefined || number === undefined) return false;
      tx.insert(consentTakenBack)
        .values(addedTakenBack(personId, number, takenBack))
        .run();
      const profileVersion = nextAfter([
        found.person.profileVersion,
        ...otherVersions(tx, personId),
      ]);
      tx.update(person).set({ profileVersion }).where(eq(person.id, personId)).run();
      return true;
    });
  }

  listConsents(personId: PersonId): Promise<readonly RecordedConsent[]> {
    return answered(() =>
      toRecorded(
        personId,
        namingDamage(personId, () =>
          this.db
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
            .orderBy(consent.number)
            .all(),
        ),
      ),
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

  async listWithFolder(): ReturnType<PersonRepository['listWithFolder']> {
    const rows = await this.db
      .select({ id: person.id, displayName: sql<unknown>`${person.displayName}` })
      .from(person)
      .where(and(isNotNull(person.folderMadeAt), sql`typeof(${person.id}) = 'text'`))
      .orderBy(person.id);
    return rows.map(({ id, displayName }) => ({
      id: asPersonId(id),
      displayName: typeof displayName === 'string' ? displayName : undefined,
    }));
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
  const found = findRow(db, personId);
  return found === undefined ? undefined : toPerson(found);
}

type FoundRow = Parameters<typeof toPerson>[0];

function findRow(db: Pick<Database, 'select'>, personId: PersonId): FoundRow | undefined {
  return namingDamage(personId, () =>
    db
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
      .where(eq(person.id, personId))
      .get(),
  );
}

/** Tells a damaged value from a database that does not answer. */
function namingDamage<Result>(personId: PersonId, read: () => Result): Result {
  try {
    return read();
  } catch (cause) {
    const place = damagedPlace(cause);
    if (place === undefined) throw cause;
    throw new UnreadablePersonError(personId, place, { cause });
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
  // Also none that a record of one that was taken back names, so that this one never does.
  const ended = tx
    .select({ number: sql<unknown>`${consentTakenBack.number}` })
    .from(consentTakenBack)
    .where(eq(consentTakenBack.personId, personId))
    .all();
  const number = nextAfter([
    ...ofConsents(tx, personId, consent.number),
    ...ended.map((row) => row.number),
  ]);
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

/** Every version of the details that is kept beside the person's own: with a consent, or for the folder. */
const otherVersions = (tx: Transaction, personId: PersonId): readonly unknown[] => [
  ...ofConsents(tx, personId, consent.profileVersion),
  ...tx
    .select({ stored: sql<unknown>`${person.folderProfileVersion}` })
    .from(person)
    .where(eq(person.id, personId))
    .all()
    .map(({ stored }) => stored),
];
