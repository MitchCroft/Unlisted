import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PersonResult } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import type { AppDatabase } from '../open-database.js';
import { preparePostgres } from '../postgres.js';
import { openSqlite } from '../sqlite.js';
import { APP, connectPglite, sharedPostgres, withTempFolder } from '../test-support.js';
import { createPersonRepository } from './index.js';
import { named, owner, seedOwner, startApp, wholePeople } from './test-support.js';

/** An app that can be stopped and started again on the same database and the same disk. */
interface Machine {
  readonly dataRoot: string;
  /** Opens the database again, as a new process does. */
  readonly restart: () => Promise<AppDatabase>;
}

async function onSqlite(run: (machine: Machine) => Promise<void>): Promise<void> {
  await withTempFolder(async (folder) => {
    let database: AppDatabase | undefined;
    const restart = async (): Promise<AppDatabase> => {
      await database?.close();
      database = await openSqlite({ path: join(folder, 'unlisted.db'), ...APP });
      return database;
    };
    try {
      await seedOwner(await restart());
      await run({ dataRoot: join(folder, 'data'), restart });
    } finally {
      await database?.close();
    }
  });
}

const emptyPostgres = sharedPostgres();

async function onPostgres(run: (machine: Machine) => Promise<void>): Promise<void> {
  await withTempFolder(async (folder) => {
    const client = await emptyPostgres();
    const restart = (): Promise<AppDatabase> => preparePostgres(connectPglite(client), APP);
    await seedOwner(await restart());
    await run({ dataRoot: join(folder, 'data'), restart });
  });
}

/**
 * Stops the app after so many steps: what it asks then is never answered, so nothing more happens. The
 * moments before and after each call to the database are steps of their own.
 */
class Stop {
  readonly reached: Promise<'stopped'>;
  private reach: () => void = () => undefined;
  private left = Infinity;

  constructor() {
    this.reached = new Promise((resolve) => {
      this.reach = () => {
        resolve('stopped');
      };
    });
  }

  after(steps: number): void {
    this.left = steps;
  }

  /** The same object, with every method in steps. */
  readonly steps = <Part extends object>(part: Part): Part =>
    new Proxy(part, {
      get: (target, name) => {
        const method: unknown = Reflect.get(target, name);
        if (typeof method !== 'function') return method;
        return async (...values: readonly unknown[]) => {
          await this.step();
          const answer: unknown = await Reflect.apply(method, target, values);
          await this.step();
          return answer;
        };
      },
    });

  private step(): Promise<void> {
    if (this.left > 0) {
      this.left -= 1;
      return Promise.resolve();
    }
    this.reach();
    return new Promise(() => undefined);
  }
}

// The work itself takes about a second. The limit is for a machine that is busy with others.
const options = { timeout: 60_000 };

describe.each([
  ['SQLite', onSqlite],
  ['Postgres', onPostgres],
])(
  '[isolation-rule-1] people and their folders on a real disk, with %s',
  options,
  (_name, onMachine) => {
    it.each([
      ['the folder can be made', true],
      ['the folder cannot be made, and the person is taken back', false],
    ])('are never half there, whenever the app stops, when %s', async (_case, works) => {
      const expected = works ? 'added' : 'failed';
      const ends = new Set<string>();
      const saved = new Set<boolean>();
      await onMachine(async ({ dataRoot, restart }) => {
        const folders = join(dataRoot, 'people');
        let app = await startApp(await restart(), dataRoot);
        // Each call has a moment before and after it. There are far fewer than this.
        for (let steps = 0; steps < 30 && !ends.has(expected); steps += 1) {
          const name = `Example ${String(steps)}`;
          const before = await wholePeople(app, dataRoot);
          const stop = new Stop();
          const { people } = await startApp(await restart(), dataRoot, stop.steps);
          if (!works) await rename(folders, `${dataRoot}-aside`);
          stop.after(steps);
          const adding = people.add(owner, named(name)).then(
            () => 'added',
            () => 'failed',
          );
          const end = await Promise.race([adding, stop.reached]);
          ends.add(end);
          if (!works) await rename(`${dataRoot}-aside`, folders);

          app = await startApp(await restart(), dataRoot);
          const after = await wholePeople(app, dataRoot);
          const isThere = after.includes(name);
          saved.add(isThere);
          expect(after).toEqual(isThere ? [...before, name].sort() : before);
          if (end !== 'stopped') expect(isThere).toBe(works);

          const again = await app.people.add(owner, named(name));
          expect(again).toMatchObject(isThere ? { reason: 'already-added' } : { ok: true });
          expect(await wholePeople(app, dataRoot)).toEqual([...before, name].sort());
        }
      });
      expect(ends).toEqual(new Set(['stopped', expected]));
      // Some of the stops were before the person was saved, and some after.
      expect(saved).toEqual(new Set([false, true]));
    });

    it('get no new folder in place of one that is gone, whatever happens', async () => {
      await onMachine(async ({ dataRoot, restart }) => {
        const app = await startApp(await restart(), dataRoot);
        const added = await app.people.add(owner, named('Zoe Example'));
        if (!added.ok) throw new Error('refused');
        const { id } = added.person;
        await rm(join(dataRoot, 'people', id), { recursive: true });

        const { people } = await startApp(await restart(), dataRoot);
        const consent = { givenFor: 'self', wording: 'Another text' } as const;
        const profile = {
          name: 'Zoe Newname',
          email: 'zoe@example.org',
          country: 'United Kingdom',
        };
        const results: PersonResult[] = [
          await people.changeProfile(owner, id, {
            basedOn: 1,
            profile: { ...profile, place: 'uk' },
          }),
          await people.changeSettings(owner, id, { displayName: 'Zoe' }),
          await people.giveConsent(owner, id, { basedOn: 2, ...consent }),
        ];
        expect(results).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
        const again = { profile: { ...profile, place: 'uk' } };
        expect(await people.add(owner, again)).toMatchObject({ reason: 'already-added' });

        const last = await startApp(await restart(), dataRoot);
        expect(await last.known.folderStatus(id)).toBe('made');
        expect(await readdir(join(dataRoot, 'people'))).toEqual([]);
        await expect(last.folders.open(id)).rejects.toMatchObject({ problem: 'missing' });
      });
    });

    it('stay when the folder cannot be made at a start, and get it at the next one', async () => {
      await onMachine(async ({ dataRoot, restart }) => {
        const stop = new Stop();
        const first = await startApp(await restart(), dataRoot, stop.steps);
        // One call to save the person. Nothing after that.
        stop.after(2);
        void first.people.add(owner, named('Zoe Example'));
        await stop.reached;
        const [id = ''] = await createPersonRepository(await restart()).listWithoutFolder();
        const inTheWay = join(dataRoot, 'people', id);
        await writeFile(inTheWay, '');

        const { repository, logger } = await startApp(await restart(), dataRoot);
        expect(await repository.listWithoutFolder()).toEqual([id]);
        expect(logger.entries).toMatchObject([{ level: 'error', fields: { problem: 'unsafe' } }]);
        expect(logger.contains(id)).toBe(false);

        await rm(inTheWay);
        const app = await startApp(await restart(), dataRoot);
        expect(await wholePeople(app, dataRoot)).toEqual(['Zoe Example']);
      });
    });
  },
);

describe(
  '[isolation-rule-1] a process of the app that is killed while it adds people',
  options,
  () => {
    it('leaves everybody whole, and nobody is lost', async () => {
      await onSqlite(async ({ dataRoot, restart }) => {
        await startApp(await restart(), dataRoot);
        const reported: unknown[] = [];
        for (const [round, wait] of [0, 3, 7].entries()) {
          const database = await restart();
          const file = database.dialect === 'sqlite' ? join(dataRoot, '..', 'unlisted.db') : '';
          const child = fork(
            fileURLToPath(new URL('./add-people-in-own-process.ts', import.meta.url)),
            [file, dataRoot, `Round ${String(round)} Person`],
            { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
          );
          try {
            child.on('message', (name) => reported.push(name));
            await once(child, 'message');
            // Not the same moment each time. What is checked holds for any.
            await new Promise((resolve) => setTimeout(resolve, wait));
          } finally {
            const gone = once(child, 'exit');
            child.kill('SIGKILL');
            await gone;
          }
          const app = await startApp(await restart(), dataRoot);
          const there = await wholePeople(app, dataRoot);
          expect(there).toEqual(expect.arrayContaining(reported));
        }
      });
    });
  },
);
