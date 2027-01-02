import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseError, LINK_PURPOSES, Secret } from '@unlisted/core';
import { linksToMake } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAccountRepository } from '../accounts/index.js';
import { ann, ben, cas, entry, local } from '../accounts/test-support.js';
import { run, type TestDatabase } from '../audit/test-support.js';
import { preparePostgres } from '../postgres.js';
import { testDatabases } from '../requests/test-support.js';
import { openSqlite } from '../sqlite.js';
import { APP, connectPglite, sharedPostgres, withTempFolder } from '../test-support.js';
import { createLinkRepository, linkRepositoryWith } from './index.js';
import { TEST_CHANGES } from './test-change.js';
import { OVER, admin, linksOn, tokens } from './test-support.js';

/** What is really stored about a link, and what happens when that is damaged. */

const emptyPostgres = sharedPostgres();
const samples = linksToMake({ admin, accountId: ben, email: 'new@example.org' });

const on = (database: TestDatabase) =>
  linksOn(linkRepositoryWith(database, APP.clock, TEST_CHANGES), APP.clock);

async function addAccounts(database: TestDatabase): Promise<void> {
  const accounts = createAccountRepository(database, APP.clock);
  await accounts.addLocal(local(ann, { role: 'admin' }), entry());
  await accounts.addLocal(local(ben), entry());
  await accounts.addLocal(local(cas, { role: 'admin' }), entry());
}

describe.each(['sqlite', 'postgres'] as const)('[links] what %s holds', (dialect) => {
  /** All that is stored, as text. For SQLite the bytes of every file, with what is no longer in use. */
  async function withAll(
    use: (database: TestDatabase, all: () => Promise<string>) => Promise<void>,
  ): Promise<void> {
    if (dialect === 'postgres') {
      const client = await emptyPostgres();
      const database = await preparePostgres(connectPglite(client), APP);
      await use(database as unknown as TestDatabase, async () => {
        const tables = await client.query<{ xml: string }>(
          `select query_to_xml(format('select * from %I', tablename), true, false, '')::text as xml
            from pg_tables where schemaname = 'public'`,
        );
        return tables.rows.map(({ xml }) => xml).join('\n');
      });
      return;
    }
    await withTempFolder(async (folder) => {
      const database = await openSqlite({ ...APP, path: join(folder, 'unlisted.db') });
      try {
        await use(database, async () => {
          const files = await readdir(folder, { recursive: true, withFileTypes: true });
          const texts = files
            .filter((file) => file.isFile())
            .map((file) => readFile(join(file.parentPath, file.name), 'latin1'));
          return (await Promise.all(texts)).join('\n');
        });
      } finally {
        await database.close();
      }
    });
  }

  it('is no token, in no table, and neither has the log, the list or an error', async () => {
    await withAll(async (database, all) => {
      await addAccounts(database);
      const { links, logger, make, look, use } = on(database);
      const given: Secret[] = [];
      const seen: unknown[] = [];
      for (const purpose of LINK_PURPOSES) {
        const { token, ...made } = await make(samples[purpose]);
        given.push(token);
        seen.push(made, await look(token), await links.list(admin));
        seen.push(await use(purpose, token, 'Ben', 'is refused'));
        seen.push(
          await use(purpose, token, 'Ben', 'fails').catch((error: unknown) => String(error)),
        );
        const stored = await all();
        // To see that the text has what is stored.
        expect(stored).toContain(tokens.hashOf(token));
        expect(stored).not.toContain(token.reveal());
        seen.push(await use(purpose, token), await use(purpose, token));
      }
      const typed = new Secret('marker-of-a-stranger');
      seen.push(await look(typed), await look(typed));
      const everything = [await all(), JSON.stringify(seen), JSON.stringify(logger.entries)];
      expect(logger.entries).not.toEqual([]);
      for (const text of everything) {
        for (const token of [...given, typed]) {
          expect(token.reveal().length).toBeGreaterThan(19);
          expect(text).not.toContain(token.reveal());
        }
      }
      // The hash of a token is of no use, and only the table of links has it.
      const entries = JSON.stringify(await run(database, 'select * from audit_event'));
      for (const token of given) expect(entries).not.toContain(tokens.hashOf(token));
      expect(entries).not.toContain('new@example.org');
      expect(entries).toContain('link-used');
    });
  }, 60_000);
});

describe.each(testDatabases())('[links] a damaged link in %s', (_name, open) => {
  let database: TestDatabase;
  beforeEach(async () => {
    database = await open();
    await addAccounts(database);
  });
  afterEach(() => database.close());

  const DAMAGE = [
    [`purpose = 'marker'`, 'account_link.purpose'],
    [`purpose = 'Invitation'`, 'account_link.purpose'],
    // It would be taken for the link of an account.
    [`purpose = 'new-password'`, 'account_link.account_id'],
    [`account_id = '${ben}'`, 'account_link.account_id'],
    ['email = null', 'account_link.email'],
  ] as const;

  it.each(DAMAGE)('works no more, is on the list and hides no other: %s', async (set, place) => {
    const { links, logger, look, make, use } = on(database);
    const { id, token } = await make(samples.invitation);
    const other = await make(samples['other-service']);
    await run(database, `update account_link set ${set} where id = '${id}'`);

    for (let count = 0; count < 3; count += 1) expect(await look(token)).toEqual(OVER);
    for (const purpose of LINK_PURPOSES) expect(await use(purpose, token)).toEqual(OVER);
    const errors = logger.entries.filter(({ level }) => level === 'error');
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).toContain(place);
    expect(logger.contains('marker')).toBe(false);

    const listed = await links.list(admin);
    expect(listed).toMatchObject({
      ok: true,
      links: [{ id: other.id, isOpen: true }],
      damaged: [{ id, place }],
    });
    expect((await look(other.token)).ok).toBe(true);
    expect(await links.withdraw(admin, id)).toEqual({ ok: true });
    expect(await links.list(admin)).toMatchObject({ links: [{ id: other.id }], damaged: [] });
  });

  it('is withdrawn with the word that the audit trail has for it', async () => {
    const { links, make } = on(database);
    const invitation = await make(samples.invitation);
    const password = await make(samples['new-password']);
    await run(database, `update account_link set purpose = 'later'`);
    for (const { id } of [invitation, password]) await links.withdraw(admin, id);
    const rows = await run(
      database,
      `select action, details from audit_event where action like 'link-withdrawn%' order by action`,
    );
    const details = (row: unknown): unknown => {
      const { details: text } = row as { readonly details: unknown };
      return typeof text === 'string' ? JSON.parse(text) : text;
    };
    expect(rows.map(details)).toEqual([
      { link: invitation.id, purpose: 'unknown' },
      { link: password.id, account: ben, purpose: 'unknown' },
    ]);
  });

  it('fails as one of the database, without what is stored', async () => {
    const { make } = on(database);
    const { token } = await make(samples.invitation);
    await run(database, `update account_link set purpose = 'marker'`);
    const repository = createLinkRepository(database, APP.clock);
    for (const work of [
      () => repository.find(tokens.hashOf(token)),
      () => repository.use(tokens.hashOf(token), () => undefined),
    ]) {
      const error: unknown = await work().catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(DatabaseError);
      expect(error).toMatchObject({ code: 'UNREADABLE_VALUE', place: 'account_link.purpose' });
      expect(String(error)).not.toContain('marker');
    }
  });
});

describe.each(testDatabases())('[links] a link in %s that was left behind', (_name, open) => {
  // What changes an account ends these links in the same step, so this is the second lock on the same door.
  it.each([
    [`update account set role = 'user' where id = '${ann}'`, 'the admin who made it'],
    [`update account set status = 'disabled' where id = '${ann}'`, 'the admin who made it'],
    [`update account set status = 'marker' where id = '${ben}'`, 'its account'],
  ])('works no more: %s', async (statement) => {
    const database = await open();
    try {
      await addAccounts(database);
      const { look, make, use } = on(database);
      const { token } = await make(samples['new-password']);
      await run(database, statement);
      expect(await look(token)).toEqual(OVER);
      expect(await use('new-password', token)).toEqual(OVER);
    } finally {
      await database.close();
    }
  });

  it('goes with the account that it is for, and with the one that made it', async () => {
    const database = await open();
    try {
      await addAccounts(database);
      const { make } = on(database);
      await make(samples.invitation);
      await make(samples['changed-address']);
      await run(database, `delete from account where id = '${ben}'`);
      expect(await run(database, 'select purpose from account_link')).toEqual([
        { purpose: 'invitation' },
      ]);
      await run(database, `delete from account where id = '${ann}'`);
      expect(await run(database, 'select purpose from account_link')).toEqual([]);
    } finally {
      await database.close();
    }
  });
});

describe('[links] a time of a link that is none', () => {
  it.each([
    [`made_at = 9000000000000000`, 'account_link.made_at'],
    [`ends_at = 'marker'`, 'account_link.ends_at'],
  ])('makes it damaged in SQLite: %s', async (set, place) => {
    await withTempFolder(async (folder) => {
      const database = await openSqlite({ ...APP, path: join(folder, 'unlisted.db') });
      try {
        await addAccounts(database);
        const { links, look, make, use } = on(database);
        const { token, id } = await make(samples['new-password']);
        const other = await make(samples['other-service']);
        await run(database, `update account_link set ${set} where id = '${id}'`);
        expect(await look(token)).toEqual(OVER);
        expect(await use('new-password', token)).toEqual(OVER);
        const listed = { links: [{ id: other.id }], damaged: [{ id, place }] };
        expect(await links.list(admin)).toMatchObject(listed);
        // It is in nobody's way: others are made and go by themselves, and a newer one ends it.
        await make(samples.invitation);
        expect(await links.removeOver()).toBe(0);
        await make(samples['new-password']);
        expect(await links.list(admin)).toMatchObject({ links: [{}, {}, {}], damaged: [] });
        await run(database, `update account_link set ${set}`);
        expect(await links.withdraw(admin, other.id)).toEqual({ ok: true });
      } finally {
        await database.close();
      }
    });
  });

  it.each(['made_at', 'ends_at'])('makes it damaged in Postgres: %s', async (column) => {
    const client = await emptyPostgres();
    const prepared = await preparePostgres(connectPglite(client), APP);
    const database = prepared as unknown as TestDatabase;
    await addAccounts(database);
    const { links, look, make } = on(database);
    for (const time of ['infinity', '-infinity']) {
      const { token } = await make(samples.invitation);
      await client.query(`update account_link set ${column} = '${time}'`);
      expect(await look(token)).toEqual(OVER);
      expect(await links.list(admin)).toMatchObject({
        links: [],
        damaged: [{ place: `account_link.${column}` }],
      });
    }
  });
});
