import {
  asRequestRef,
  type AccountId,
  type PersonId,
  type UpstreamRecord,
  type UpstreamRequest,
} from '@unlisted/core';
// By path, not by name: this package does not depend on the other one, only these tests do.
import { readUpstreamRecord } from '../../../upstream-adapter/src/state/index.js';
import { preparePostgres } from '../postgres.js';
import {
  APP,
  connectPglite,
  openTestSqlite,
  seedAccounts,
  seedPerson,
  sharedPostgres,
} from '../test-support.js';
import type { AppDatabase, SqliteAppDatabase } from '../open-database.js';

/** Helpers for the tests of stored requests. All data is synthetic. */

/** The databases that every test here runs on. Call it at the top level of a file. */
export function testDatabases(): readonly (readonly [string, () => Promise<SqliteAppDatabase>])[] {
  const emptyPostgres = sharedPostgres();
  const openTestPostgres = async (): Promise<AppDatabase> =>
    preparePostgres(connectPglite(await emptyPostgres()), APP);
  return [
    ['SQLite', openTestSqlite],
    // The two databases have the same tables, so the SQLite types describe the Postgres ones too.
    ['Postgres', openTestPostgres as unknown as typeof openTestSqlite],
  ];
}

/** Adds these people, each with the account that owns them. */
export async function seedPeople(
  database: AppDatabase,
  people: readonly (readonly [PersonId, AccountId])[],
): Promise<void> {
  const { db, schema } = database as SqliteAppDatabase;
  const owners = [...new Set(people.map(([, owner]) => owner))];
  await db.insert(schema.account).values(seedAccounts(owners));
  await db.insert(schema.person).values(people.map(([id, owner]) => seedPerson(id, owner)));
}

/** Reads the record in this folder as the gateway does. */
export async function readFolder(home: string): Promise<UpstreamRecord> {
  const nothing = { fingerprint: undefined, requests: [], waiting: [], mailRead: [] };
  return (await readUpstreamRecord(home)) ?? nothing;
}

/**
 * A record with these requests and the same text in all that is free text. The letter of the first one
 * went, unless all are drafts, and the others wait.
 */
export function recordOf(
  refs: readonly string[],
  text = 'Please delete my data.',
  first: 'sent' | 'draft' = 'sent',
): UpstreamRecord {
  const requests = refs.map((ref, index): UpstreamRequest => {
    const isSent = first === 'sent' && index === 0;
    return {
      ref: asRequestRef(ref),
      brokerKey: `broker-${ref}`,
      brokerName: text,
      ownPhoneCompany: false,
      state: isSent ? 'sent' : 'draft',
      via: 'email',
      answer: 'not_sent',
      reminder: 'none',
      ...(isSent ? { sentAt: new Date(0), sentLetter: { subject: text, text } } : {}),
      log: ['Letter written.', text],
      sendRefused: false,
    };
  });
  const waiting = requests
    .filter(({ state }) => state === 'draft')
    .map(({ ref, brokerName }) => ({
      ref,
      kind: 'first-letter' as const,
      brokerName,
      to: 'privacy@broker.example.org',
      subject: text,
      text,
      byHandOnly: false,
    }));
  return { fingerprint: 'fingerprint-1', requests, waiting, mailRead: [] };
}
