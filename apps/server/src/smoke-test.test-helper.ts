import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import {
  AccessService,
  People,
  asAccountId,
  asJobId,
  asPersonId,
  type Actor,
  type PlaceList,
} from '@unlisted/core';
import {
  createAuditRepository,
  createJobRepository,
  createKnownPeople,
  createPersonRepository,
  openDatabase,
  type AppDatabase,
  type SqliteAppDatabase,
} from '@unlisted/db';
import { DiskPersonFolders, NodeTimers } from '@unlisted/jobs';
// By path, not by name: nothing else in the server reads the record by itself.
import { readUpstreamRecord } from '../../../packages/upstream-adapter/src/state/index.js';
import { SystemClock } from './compose.js';
import { loadConfig } from './config.js';
import { ConsoleLogger } from './infrastructure/console-logger.js';

/**
 * What docker/smoke-test.sh runs inside the container, beside the app and with its settings, because nothing
 * in a browser can start a job yet. It is not in the image: the script lends it to the container. The
 * person is made up.
 *
 *   add-person          prints the id of a new person
 *   prepare <person>    puts the writing of letters into the queue, and prints the id of the job
 *   state <person> <job>    prints the state of the job
 *   wait <person> <job>     waits until the job has ended, and prints its state
 *   letters <person>    prints how many letters wait, and how many were sent
 */
const owner: Actor = {
  accountId: asAccountId('5a0ce7e5-0000-4000-8000-000000000001'),
  role: 'user',
};
const PLACES: PlaceList = {
  places: [{ key: 'uk', countries: ['GB'] }],
  countries: [{ code: 'GB', name: 'United Kingdom', otherNames: [] }],
  regions: [],
};

const config = loadConfig(process.env);
const clock = new SystemClock();
const logger = new ConsoleLogger('error', clock, (text) => process.stderr.write(text));

async function addPerson(database: AppDatabase): Promise<string> {
  // The two databases have the same tables, so the SQLite types describe the Postgres ones too.
  const { db, schema } = database as SqliteAppDatabase;
  const now = clock.now();
  await db
    .insert(schema.account)
    .values({
      id: owner.accountId,
      displayName: 'Smoke test',
      email: 'smoke-test@example.org',
      role: 'user',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const people = new People({
    repository: createPersonRepository(database),
    folders: new DiskPersonFolders({
      dataRoot: config.dataRoot,
      people: createKnownPeople(database, clock),
      userId: process.geteuid?.(),
    }),
    access: new AccessService(database.accessRepository),
    audit: createAuditRepository(database, clock),
    places: PLACES,
    clock,
    ids: { newId: randomUUID },
    logger,
  });
  const added = await people.add(owner, {
    profile: {
      name: 'Ann Example',
      email: 'requests@example.org',
      city: 'Leeds',
      country: 'United Kingdom',
      place: 'uk',
    },
    consent: { givenFor: 'self', wording: 'Made up for the smoke test' },
  });
  if (!added.ok) throw new Error(`The person was not added: ${added.reason}`);
  return added.person.id;
}

async function run([command, person = '', job = '']: readonly string[]): Promise<string> {
  const database = await openDatabase({
    url: config.databaseUrl,
    clock,
    timers: new NodeTimers(),
    appVersion: 'smoke-test',
    logger,
  });
  try {
    const personId = asPersonId(person);
    const jobs = createJobRepository(database);
    const state = async (): Promise<string> =>
      (await jobs.find(personId, asJobId(job)))?.state ?? 'unknown';
    switch (command) {
      case 'add-person':
        return await addPerson(database);
      case 'prepare': {
        const id = asJobId(randomUUID());
        await jobs.add({
          id,
          personId,
          kind: 'prepare',
          arguments: {},
          requestedBy: owner.accountId,
          createdAt: clock.now(),
        });
        return id;
      }
      case 'state':
        return await state();
      case 'wait':
        while (['queued', 'running'].includes(await state())) await pause(250);
        return await state();
      case 'letters': {
        const record = await readUpstreamRecord(join(config.dataRoot, 'people', personId));
        const { requests = [], waiting = [] } = record ?? {};
        const sent = requests.filter(({ sentAt }) => sentAt !== undefined).length;
        return `${String(waiting.length)} wait, ${String(sent)} sent`;
      }
      default:
        throw new Error('No such command');
    }
  } finally {
    await database.close();
  }
}

console.log(await run(process.argv.slice(2)));
