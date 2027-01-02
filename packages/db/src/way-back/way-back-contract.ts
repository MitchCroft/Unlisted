import type { EventEmitter } from 'node:events';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FIRST_ADMIN_ADDRESS,
  PAGE_HEADER,
  ROUTES,
  SESSION_ADDRESS,
  type TrailAnswer,
} from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { sql, type SQL } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
// By path, not by name: this package does not depend on it, only this test does.
import { freePort } from '../../../testing/src/server-process/server-process.test-helper.js';
import { createAccountRepository } from '../accounts/index.js';
import { PASSWORD_ONLY, ann, ben, cas, entry, local } from '../accounts/test-support.js';
import { openDatabase, type AppDatabase } from '../open-database.js';
import { APP } from '../test-support.js';

/**
 * What the command has to do on each database, as it and the app really run: each in a process of its own. Only a
 * test may start one, so this gets what starts them. All data is synthetic.
 */
const file = (path: string) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));
const SERVER = file('apps/server/src/main.ts');
const COMMAND = file('apps/server/src/way-back/cli.ts');
const CODE = 'made-up-code-for-the-first-admin';
const OLD = 'marker horse battery staple';
const NEW = 'marker another horse battery';

export type Settings = Readonly<Record<string, string>>;
/** A program of this repository that runs. */
interface Running extends EventEmitter {
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  readonly exitCode: number | null;
  kill(signal: 'SIGTERM'): boolean;
}
export type Start = (script: string, typed: string[], env: NodeJS.ProcessEnv) => Running;

/** Where a database is, or can be. */
export interface Place {
  readonly settings: Settings;
  /** Everything that is stored, for a comparison. */
  readonly all: () => Promise<unknown>;
  readonly open: () => Promise<AppDatabase>;
}

export const settingsFor = (folder: string, url: string): Settings => ({
  BASE_URL: 'http://127.0.0.1:3000',
  DATA_ROOT: join(folder, 'people'),
  SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
  DATABASE_URL: url,
  LISTEN_ADDRESS: '127.0.0.1',
});
export const opener = (url: string) => (): Promise<AppDatabase> =>
  openDatabase({ url, ...APP, logger: new RecordingLogger() });

interface Ended {
  readonly exitCode: unknown;
  readonly output: string;
  readonly problem: string;
}

/** The command, without a terminal. */
export async function wayBack(
  start: Start,
  settings: Settings,
  ...typed: readonly string[]
): Promise<Ended> {
  const child = start(COMMAND, [...typed], settings);
  const written = { output: '', problem: '' };
  child.stdout?.on('data', (text: Buffer) => (written.output += text.toString()));
  child.stderr?.on('data', (text: Buffer) => (written.problem += text.toString()));
  const [exitCode] = (await once(child, 'close')) as unknown[];
  return { exitCode, ...written };
}
const tokenIn = ({ output }: Ended): string => /^http\S+\/link#(\S+)$/m.exec(output)?.[1] ?? '';

/** Runs the app for as long as `work` takes, and gives what it wrote. */
async function whileAppRuns(
  start: Start,
  settings: Settings,
  work: (at: string) => Promise<void>,
): Promise<string> {
  const at = settings['BASE_URL'] ?? '';
  const child = start(SERVER, [], { ...settings, SETUP_TOKEN: CODE });
  let written = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (text: Buffer) => (written += text.toString()));
  }
  const ended = once(child, 'close');
  try {
    await vi.waitFor(
      async () => {
        if (child.exitCode !== null) throw new Error(`The app did not start: ${written}`);
        expect((await fetch(`${at}/healthz`)).status).toBe(200);
      },
      { timeout: 40_000, interval: 100 },
    );
    await work(at);
  } finally {
    child.kill('SIGTERM');
    await ended;
  }
  return written;
}

/** Somebody's browser, as far as it is needed here. */
class Browser {
  private cookie = '';
  private pageToken = '';
  constructor(private readonly at: string) {}

  async send(method: string, path: string, body?: object): Promise<Response> {
    const answer = await fetch(`${this.at}${path}`, {
      method,
      headers: {
        ...{ origin: this.at, cookie: this.cookie, [PAGE_HEADER]: this.pageToken },
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const kept = answer.headers.getSetCookie().map((line) => line.split(';')[0]);
    if (kept.length > 0) this.cookie = kept.join('; ');
    this.pageToken = answer.headers.get(PAGE_HEADER) ?? this.pageToken;
    return answer;
  }
  async signIn(password: string): Promise<number> {
    return (await this.send('POST', SESSION_ADDRESS, { email: 'ann@example.org', password }))
      .status;
  }
}

/** Ann is an admin, and so is Cas if `others` says so. Ben is not. */
export async function withAccounts({ open }: Place, others: boolean): Promise<void> {
  const database = await open();
  const accounts = createAccountRepository(database, APP.clock);
  await accounts.addLocal(local(ann, { role: 'admin' }), entry());
  await accounts.addLocal(local(ben), entry());
  if (others) await accounts.addLocal(local(cas, { role: 'admin' }), entry());
  await database.close();
}

/** `on` gives each test a place of its own, in which there is no database of the app yet. */
export function describeWayBack(
  name: 'SQLite' | 'a real Postgres server',
  start: Start,
  on: (run: (place: Place) => Promise<void>) => Promise<void>,
): void {
  const command = (settings: Settings, ...typed: readonly string[]) =>
    wayBack(start, settings, ...typed);

  it('lets the only admin in again beside the running app', async () => {
    await on(async ({ settings, all }) => {
      const port = String(await freePort());
      const own = { ...settings, PORT: port, BASE_URL: `http://127.0.0.1:${port}` };
      const secrets: string[] = [];
      const log = await whileAppRuns(start, own, async (at) => {
        const [signedIn, visitor] = [new Browser(at), new Browser(at)];
        const first = { code: CODE, displayName: 'Ann Example', email: 'ann@example.org' };
        await signedIn.send('POST', FIRST_ADMIN_ADDRESS, { ...first, password: OLD });
        expect(await signedIn.signIn(OLD)).toBe(200);

        // Several at once, and the app goes on.
        const made = await Promise.all([command(own), command(own), command(own)]);
        for (const each of made) {
          expect(each).toMatchObject({ exitCode: 0, problem: '' });
          expect(each.output).toContain(`${at}/link#`);
        }
        const tokens = made.map(tokenIn);
        secrets.push(...tokens);
        expect((await signedIn.send('GET', SESSION_ADDRESS)).status).toBe(200);
        const looked = await Promise.all(
          tokens.map((token) => visitor.send('POST', ROUTES.lookAtLink.url, { token })),
        );
        expect(looked.filter(({ ok }) => ok)).toHaveLength(1);
        const token = tokens[looked.findIndex(({ ok }) => ok)];

        const trail = (await (
          await signedIn.send('GET', ROUTES.ownTrail.url)
        ).json()) as TrailAnswer;
        const ofCommand = trail.lines.filter(
          ({ what }) => what?.action === 'link-made-for-account',
        );
        expect(ofCommand).toHaveLength(3);
        for (const { by, what } of ofCommand) {
          expect(by).toBeUndefined();
          expect(what?.details).toMatchObject({ purpose: 'new-password', how: 'by-command' });
        }
        // Until the link is used, nothing else is another.
        expect(await new Browser(at).signIn(OLD)).toBe(200);
        const body = { token, password: NEW };
        expect((await visitor.send('POST', ROUTES.usePasswordLink.url, body)).ok).toBe(true);
        expect((await signedIn.send('GET', SESSION_ADDRESS)).status).toBe(401);
        expect(await new Browser(at).signIn(OLD)).toBe(401);
        expect(await signedIn.signIn(NEW)).toBe(200);
        expect((await visitor.send('POST', ROUTES.usePasswordLink.url, body)).ok).toBe(false);
      });
      // While the app is stopped. It has to be able to go on after that.
      const made = await command(own);
      expect(made).toMatchObject({ exitCode: 0, problem: '' });
      secrets.push(tokenIn(made));
      const later = await whileAppRuns(start, own, async (at) => {
        const visitor = new Browser(at);
        const body = { token: tokenIn(made), password: OLD };
        expect((await visitor.send('POST', ROUTES.usePasswordLink.url, body)).ok).toBe(true);
        expect(await visitor.signIn(OLD)).toBe(200);
      });
      const stored = JSON.stringify(await all());
      for (const secret of secrets) {
        expect(secret).toMatch(/^[\w-]{40,}$/);
        for (const text of [log, later, stored]) expect(text).not.toContain(secret);
      }
    });
  });

  it('asks for one of several admins, and changes nothing until then', async () => {
    await on(async (place) => {
      await withAccounts(place, true);
      const before = await place.all();
      const without = await command(place.settings);
      expect(without).toMatchObject({ exitCode: 1, problem: '' });
      expect(without.output).toContain('  ann@example.org\n  cas@example.org');
      expect(without.output).not.toContain('ben@');
      for (const typed of ['ben@example.org', 'nobody@example.org', '--help']) {
        const { exitCode, output } = await command(place.settings, typed);
        expect([exitCode, tokenIn({ exitCode, output, problem: '' })]).toEqual([1, '']);
      }
      expect(await place.all()).toEqual(before);
      const named = await command(place.settings, 'Cas@example.org');
      expect(named.exitCode).toBe(0);
      expect(named.output).toContain('new password of cas@example.org');
    });
  });

  it('says why when nobody can get a link', async () => {
    await on(async (place) => {
      await withAccounts(place, true);
      const database = await place.open();
      const accounts = createAccountRepository(database, APP.clock);
      await accounts.setRole(ann, 'user', PASSWORD_ONLY, entry());
      await database.close();
      const { BASE_URL: _, ...rest } = place.settings;
      const service = {
        ...{ PASSWORD_SIGN_IN: 'false', OIDC_ISSUER: 'https://login.example.org' },
        ...{
          OIDC_CLIENT_ID: 'unlisted',
          OIDC_CLIENT_SECRET: 'made-up',
          OIDC_ADMIN_GROUP: 'admins',
        },
      };
      const before = await place.all();
      const said = async (settings: Settings, ...typed: readonly string[]) => {
        const { exitCode, output, problem } = await command(settings, ...typed);
        expect([exitCode, problem]).toEqual([1, '']);
        return output;
      };
      expect(await said(rest)).toContain('BASE_URL');
      expect(await said({ ...place.settings, ...service })).toContain('PASSWORD_SIGN_IN');
      expect(await said(place.settings, 'ann@example.org')).toContain('no active admin');
      expect(await place.all()).toEqual(before);
    });
  });

  it('never makes a database, its tables or an upgrade', async () => {
    await on(async (place) => {
      const words = name === 'SQLite' ? 'There is no database' : 'There are no tables of Unlisted';
      const nothing = await place.all();
      expect((await command(place.settings)).output).toContain(words);
      expect(await place.all()).toEqual(nothing);

      await withAccounts(place, false);
      const change = async (...statements: readonly SQL[]) => {
        const database = await place.open();
        for (const statement of statements) {
          if (database.dialect === 'sqlite') database.db.run(statement);
          else await database.db.execute(statement);
        }
        await database.close();
      };
      const history = sql.raw(
        name === 'SQLite' ? '__drizzle_migrations' : 'drizzle.__drizzle_migrations',
      );
      // As an app with one step less has left it.
      await change(
        sql`DELETE FROM database_version WHERE version = (SELECT max(version) FROM database_version)`,
        sql`DELETE FROM ${history} WHERE created_at = (SELECT max(created_at) FROM ${history})`,
      );
      const older = await place.all();
      const { exitCode, output, problem } = await command(place.settings);
      expect([exitCode, problem]).toEqual([1, '']);
      expect(output).toMatch(/This database is version \d+, and this version of Unlisted uses/);
      expect(output).toContain('More under START-10');
      expect(await place.all()).toEqual(older);
    });
  });
}
