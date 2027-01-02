import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { withTempFolder } from '../test-support.js';
import {
  describeWayBack,
  opener,
  settingsFor,
  wayBack,
  withAccounts,
  type Place,
  type Start,
} from './way-back-contract.js';

const start: Start = (script, typed, env) =>
  fork(script, typed, {
    ...{ execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
    env: { PATH: process.env['PATH'], ...env },
  });

/** A place for an SQLite file, which is not there yet. */
async function onSqlite(run: (place: Place) => Promise<void>): Promise<void> {
  await withTempFolder(async (folder) => {
    const data = join(folder, 'data');
    await mkdir(data);
    const url = `sqlite:${join(data, 'unlisted.db')}`;
    const all = async () =>
      Promise.all(
        (await readdir(data)).sort().map(async (name) => {
          const { uid, mode } = await stat(join(data, name));
          const text = (await readFile(join(data, name))).toString('latin1');
          return { name, uid, mode: mode & 0o777, text };
        }),
      );
    await run({ settings: settingsFor(folder, url), all, open: opener(url) });
  });
}

// These start the app several times. The limit is for a machine that is busy with others.
describe('[way-back] the command in a process of its own, on SQLite', { timeout: 120_000 }, () => {
  describeWayBack('SQLite', start, onSqlite);

  it('leaves the database of a newer app as it is', async () => {
    await onSqlite(async (place) => {
      await withAccounts(place, false);
      const database = await place.open();
      if (database.dialect !== 'sqlite') throw new Error('Expected SQLite');
      database.db.run(
        sql`INSERT INTO __drizzle_migrations (hash, created_at) VALUES (${randomUUID()}, 9999999999999)`,
      );
      database.db.run(
        sql`INSERT INTO database_version (version) SELECT max(version) + 1 FROM database_version`,
      );
      await database.close();
      const before = await place.all();
      const { exitCode, output } = await wayBack(start, place.settings);
      expect(exitCode).toBe(1);
      expect(output).toContain('More under START-16');
      expect(await place.all()).toEqual(before);
    });
  });
});
