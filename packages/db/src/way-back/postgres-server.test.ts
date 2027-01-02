import { fork } from 'node:child_process';
import pg from 'pg';
import { describe } from 'vitest';
import { wholeDatabase, withTempFolder } from '../test-support.js';
import {
  describeWayBack,
  opener,
  settingsFor,
  type Place,
  type Start,
} from './way-back-contract.js';

/** Opt-in, as `../postgres-server.test.ts` says: the processes need a server that both can reach. */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

const start: Start = (script, typed, env) =>
  fork(script, typed, {
    ...{ execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
    env: { PATH: process.env['PATH'], ...env },
  });

/** An empty database of a real server. It is gone afterwards. */
async function onPostgres(run: (place: Place) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_way_back_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const all = async () => {
    const client = new pg.Client({ connectionString: url.href });
    await client.connect();
    try {
      return await wholeDatabase(client);
    } finally {
      await client.end();
    }
  };
  try {
    await withTempFolder((folder) =>
      run({ settings: settingsFor(folder, url.href), all, open: opener(url.href) }),
    );
  } finally {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

describe.skipIf(serverUrl === undefined)(
  '[way-back] the command in a process of its own, on a real Postgres server',
  { timeout: 120_000 },
  () => {
    describeWayBack('a real Postgres server', start, onPostgres);
  },
);
