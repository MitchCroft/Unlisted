import { randomUUID } from 'node:crypto';
import { cp } from 'node:fs/promises';
import { asPersonId, type PersonRepository } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from '../migrations.js';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { APP, keepFirstMigrations, withTempFolder } from '../test-support.js';
import { createKnownPeople, createPersonRepository } from './index.js';
import { ann, consentBy, newPerson } from './person-repository-contract.js';
import { OLDER_VERSIONS, addToOlder, expectUpgraded, owner, seedOwner } from './test-support.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

type Open = (migrationsFolder?: string) => Promise<PostgresAppDatabase>;

/** A new database, which each call opens again, with connections of its own. */
async function withNewDatabase(
  run: (open: Open) => Promise<void>,
  isolation = 'read committed',
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_people_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`ALTER DATABASE ${name} SET default_transaction_isolation = '${isolation}'`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const connections: ReturnType<typeof connectPostgres>[] = [];
  const open: Open = (migrationsFolder = migrationsFolderFor('postgres')) => {
    const connection = connectPostgres(url.href, new RecordingLogger());
    connections.push(connection);
    const backup = (): Promise<void> => Promise.resolve();
    return preparePostgres(connection, { ...APP, migrationsFolder, backup });
  };
  try {
    await run(open);
  } finally {
    await Promise.all(connections.map((connection) => connection.close()));
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

/** A new database with several processes on it. */
const withProcesses = (
  run: (...databases: Three<PostgresAppDatabase>) => Promise<void>,
  isolation?: string,
): Promise<void> =>
  withNewDatabase(async (open) => {
    const databases: Three<PostgresAppDatabase> = [await open(), await open(), await open()];
    await seedOwner(databases[0]);
    await run(...databases);
  }, isolation);

type Three<Part> = [Part, Part, Part];

const ROUNDS = 40;

// These take a few seconds. The limit is for a machine that is busy with others.
describe.skipIf(serverUrl === undefined)(
  '[people] real Postgres server',
  { timeout: 60_000 },
  () => {
    // The second setting is one an operator can choose. A transaction would then not see what was saved
    // while it waited for its turn.
    it.each(['read committed', 'repeatable read'])(
      'adds the same person once when it is asked several times at once (%s)',
      async (isolation) => {
        await withProcesses(async (...databases) => {
          const repositories = databases.map(createPersonRepository);
          const added = new Set<string>();
          for (let round = 0; round < ROUNDS; round += 1) {
            const profile = {
              ...newPerson(ann).profile,
              name: `Example ${String(round)}`,
            };
            const ids = await Promise.all(
              [...repositories, ...repositories].map((repository) =>
                repository.add(
                  newPerson(asPersonId(randomUUID()), {
                    owner: owner.accountId,
                    profile,
                    consent: consentBy(owner.accountId),
                  }),
                ),
              ),
            );
            expect(new Set(ids).size).toBe(1);
            added.add(ids[0] ?? '');
          }
          expect(added.size).toBe(ROUNDS);
          const all = await repositories[0]?.listFor(owner.accountId);
          expect(new Set(all?.ids)).toEqual(added);
        }, isolation);
      },
    );

    it('never makes two people the same when one is corrected and one is added at once', async () => {
      await withProcesses(async (...databases) => {
        const [one, two] = databases.map(createPersonRepository) as Three<PersonRepository>;
        for (let round = 0; round < ROUNDS; round += 1) {
          const [wrong, right] = [asPersonId(randomUUID()), asPersonId(randomUUID())];
          const profile = { ...newPerson(ann).profile, name: `Example ${String(round)}` };
          const mistake = { ...profile, name: `Exmaple ${String(round)}` };
          await one.add(newPerson(wrong, { owner: owner.accountId, profile: mistake }));
          const [added, corrected] = await Promise.all([
            one.add(newPerson(right, { owner: owner.accountId, profile })),
            two.changeProfile(wrong, 1, { profile, owner: owner.accountId }),
          ]);
          expect(corrected).toEqual(added === wrong ? 'saved' : { sameAs: right });
        }
      });
    });

    it('repairs a damaged person once when the owner and a helper do it at once', async () => {
      await withProcesses(async (...databases) => {
        const [one, two] = databases.map(createPersonRepository) as Three<PersonRepository>;
        const { db, schema } = databases[2];
        const { profile } = newPerson(ann);
        await one.add(newPerson(ann, { owner: owner.accountId }));
        for (let version = 1; version <= ROUNDS; version += 1) {
          await db.update(schema.person).set({ otherEmails: sql`'5'` });
          const byOwner = { ...profile, city: `A${String(version)}` };
          const byHelper = { ...profile, city: `B${String(version)}` };
          const saved = await Promise.all([
            one.replaceUnreadable(ann, { profile: byOwner, owner: owner.accountId }),
            two.replaceUnreadable(ann, { profile: byHelper }),
          ]);
          expect([...saved].sort()).toEqual(['not-current', 'saved']);
          expect(await one.find(ann)).toMatchObject({
            profile: saved[0] === 'saved' ? byOwner : byHelper,
            profileVersion: version + 1,
          });
        }
      });
    });

    it('[consent] keeps every consent, and counts none for details that somebody changed', async () => {
      await withProcesses(async (...databases) => {
        const [one, two, three] = databases.map(createPersonRepository) as Three<PersonRepository>;
        const { profile } = newPerson(ann);
        await one.add(newPerson(ann, { owner: owner.accountId }));
        let given = 0;
        for (let version = 1; version <= ROUNDS; version += 1) {
          const consent = (wording: string): ReturnType<typeof consentBy> =>
            consentBy(owner.accountId, { wording: `${wording} ${String(version)}` });
          const [a, b, c, d] = await Promise.all([
            one.addConsent(ann, version, consent('to the old')),
            two.changeProfile(ann, version, {
              profile: { ...profile, city: `A${String(version)}` },
            }),
            three.changeProfile(ann, version, {
              profile: { ...profile, city: `B${String(version)}` },
              consent: consent('to B'),
            }),
            two.addConsent(ann, version, consent('to the old')),
          ]);
          expect([b, c].sort()).toEqual(['not-current', 'saved']);
          given += [a, c === 'saved', d].filter(Boolean).length;
          const person = await one.find(ann);
          expect(person?.profileVersion).toBe(version + 1);
          expect(person?.profile?.city).toBe(`${b === 'saved' ? 'A' : 'B'}${String(version)}`);
          expect(person?.consent?.wording).toBe(
            c === 'saved' ? `to B ${String(version)}` : undefined,
          );
        }
        expect(await one.listConsents(ann)).toHaveLength(given);
      });
    });

    it.each(['read committed', 'repeatable read'])(
      '[consent] has none after it was taken back, whatever else happens at the same moment (%s)',
      async (isolation) => {
        await withProcesses(async (...databases) => {
          const [one, two, three] = databases.map(
            createPersonRepository,
          ) as Three<PersonRepository>;
          const { profile } = newPerson(ann);
          const agreed = consentBy(owner.accountId);
          await one.add(newPerson(ann, { owner: owner.accountId, consent: agreed }));
          let ends = 0;
          for (let round = 1; round <= ROUNDS; round += 1) {
            const { profileVersion = 0 } = (await one.find(ann)) ?? {};
            const ended = { by: owner.accountId, at: APP.clock.now() };
            const answers = await Promise.all([
              one.takeBackConsent(ann, ended),
              two.addConsent(ann, profileVersion, consentBy(owner.accountId, { wording: 'Late' })),
              three.takeBackConsent(ann, ended),
              two.changeProfile(ann, profileVersion, {
                profile: { ...profile, city: `City ${String(round)}` },
                consent: consentBy(owner.accountId, { wording: 'Late' }),
              }),
              three.changeSettings(ann, { displayName: `Name ${String(round)}` }),
            ]);
            const now = await one.find(ann);
            expect(now?.consent).toBeUndefined();
            expect(now?.displayName).toBe(`Name ${String(round)}`);
            ends += [answers[0], answers[2]].filter(Boolean).length;
            expect(ends).toBeGreaterThanOrEqual(round);
            expect(await two.addConsent(ann, now?.profileVersion ?? 0, agreed)).toBe(true);
            expect((await three.find(ann))?.consent).toMatchObject({ wording: agreed.wording });
          }
          const history = await one.listConsents(ann);
          expect(history.filter(({ takenBack }) => takenBack !== undefined)).toHaveLength(ends);
        }, isolation);
      },
    );

    it.each(['read committed', 'repeatable read'])(
      '[consent] never writes to more companies for details that change at the same moment (%s)',
      async (isolation) => {
        await withProcesses(async (...databases) => {
          const [one, two, three] = databases.map(
            createPersonRepository,
          ) as Three<PersonRepository>;
          const { profile } = newPerson(ann);
          const places = [profile, { ...profile, country: 'Canada', place: 'canada_other' }];
          await one.add(newPerson(ann, { owner: owner.accountId }));
          const wider = { startingSet: 'all', workContacts: true } as const;
          for (let round = 1; round <= ROUNDS; round += 1) {
            const moved = places[round % 2] ?? profile;
            const [, isMoved, isNamed] = await Promise.all([
              two.changeSettings(ann, wider, round),
              one.changeProfile(ann, round, { profile: moved }),
              three.changeSettings(ann, { displayName: `Name ${String(round)}` }),
            ]);
            expect([isMoved, isNamed]).toEqual(['saved', true]);
            expect(await three.find(ann)).toEqual({
              ...newPerson(ann, { profile: moved, displayName: `Name ${String(round)}` }),
              owner: undefined,
              // They were saved before the move, or not at all.
              startingSet: 'people-search',
              workContacts: false,
              profileVersion: round + 1,
              isSetUp: false,
              sendsByHand: false,
            });
          }
        }, isolation);
      },
    );

    it.each(['read committed', 'repeatable read'])(
      '[consent] saves one of two choices that were counted at the same moment (%s)',
      async (isolation) => {
        await withProcesses(async (...databases) => {
          const [one, two] = databases.map(createPersonRepository) as Three<PersonRepository>;
          await one.add(newPerson(ann, { owner: owner.accountId }));
          const fewest = { startingSet: 'people-search', workContacts: false } as const;
          for (let round = 1; round <= ROUNDS; round += 1) {
            await one.changeSettings(ann, fewest);
            const [all, sellers] = await Promise.all([
              one.changeSettings(ann, { startingSet: 'all' }, 1, fewest),
              two.changeSettings(ann, { workContacts: true }, 1, fewest),
            ]);
            expect(all).toBe(!sellers);
            expect(await one.find(ann)).toMatchObject({
              startingSet: all ? 'all' : 'people-search',
              workContacts: sellers,
            });
          }
        }, isolation);
      },
    );

    it.each(OLDER_VERSIONS)(
      '[migrations] keeps a consent and a share in an upgrade from version %i by several at once',
      async (version) => {
        await withTempFolder(async (older) => {
          await cp(migrationsFolderFor('postgres'), older, { recursive: true });
          await keepFirstMigrations(older, version);
          await withNewDatabase(async (open) => {
            const first = await open(older);
            await addToOlder(first, version, (statement) => first.db.execute(statement));
            const [database] = await Promise.all([open(), open(), open()]);
            await expectUpgraded(database, version);
          });
        });
      },
    );

    it('[consent] shows a history that fits together while it changes', async () => {
      await withProcesses(async (...databases) => {
        const [one, two, three] = databases.map(createPersonRepository) as Three<PersonRepository>;
        const agreed = consentBy(owner.accountId);
        await one.add(newPerson(ann, { owner: owner.accountId, consent: agreed }));
        let isOver = false;
        const changes = async (): Promise<void> => {
          for (let round = 1; round <= ROUNDS; round += 1) {
            await one.takeBackConsent(ann, { by: owner.accountId, at: APP.clock.now() });
            await one.addConsent(ann, round + 1, agreed);
          }
          isOver = true;
        };
        const reads = async (repository: PersonRepository): Promise<void> => {
          while (!isOver) {
            const history = await repository.listConsents(ann);
            // Each was taken back before the next one was given.
            const open = history.filter(({ takenBack }) => takenBack === undefined);
            expect(open.length).toBeLessThanOrEqual(1);
            expect((await repository.find(ann))?.profile).toBeDefined();
          }
        };
        await Promise.all([changes(), reads(two), reads(three)]);
        expect(await one.listConsents(ann)).toHaveLength(ROUNDS + 1);
      });
    });

    it('[isolation-rule-1] never takes a person back whose folder is recorded at the same moment', async () => {
      await withProcesses(async (one, two) => {
        const repository = createPersonRepository(one);
        const known = createKnownPeople(two, APP.clock);
        for (let round = 0; round < ROUNDS; round += 1) {
          const id = asPersonId(randomUUID());
          const profile = { ...newPerson(ann).profile, name: `Example ${id}` };
          await repository.add(newPerson(id, { owner: owner.accountId, profile }));
          const [isGone, recorded] = await Promise.all([
            repository.removeWithoutFolder(id),
            known.recordFolder(id).then(
              () => true,
              () => false,
            ),
          ]);
          expect(isGone).toBe(!recorded);
          expect(await known.folderStatus(id)).toBe(recorded ? 'made' : 'unknown-person');
        }
      });
    });
  },
);
