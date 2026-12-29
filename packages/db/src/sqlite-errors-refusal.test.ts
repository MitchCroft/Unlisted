import { cp, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type * as Driver from 'drizzle-orm/better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import { openSqlite } from './sqlite.js';
import { APP, keepFirstMigrations, withTempFolder } from './test-support.js';

const moved = vi.hoisted((): { part: 'session' | 'dialect' | undefined } => ({ part: undefined }));

/** Lets a test have a Drizzle that works as before, but keeps a part somewhere else. */
vi.mock('drizzle-orm/better-sqlite3', async (importOriginal) => {
  const driver = await importOriginal<typeof Driver>();
  return {
    ...driver,
    drizzle: (...args: Parameters<typeof driver.drizzle>) => {
      const db = driver.drizzle(...args);
      if (moved.part === 'dialect')
        Reflect.deleteProperty(Reflect.get(db, 'session') as object, 'dialect');
      if (moved.part !== 'session') return db;
      return new Proxy(db, {
        get: (target, key) => {
          if (key === 'session') return undefined;
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? (value.bind(target) as unknown) : value;
        },
      });
    },
  };
});

describe('[logging] a database whose errors cannot be guarded', () => {
  it.each(['session', 'dialect'] as const)(
    'is refused before it is copied or upgraded if Drizzle has moved its %s, and opens again later',
    async (part) => {
      await withTempFolder(async (folder) => {
        const current = migrationsFolderFor('sqlite');
        const older = join(folder, 'older');
        await cp(current, older, { recursive: true });
        await keepFirstMigrations(older, 1);
        const path = join(folder, 'data', 'unlisted.db');
        await (await openSqlite({ path, ...APP, migrationsFolder: older })).close();
        const bytes = await readFile(path);

        moved.part = part;
        try {
          await expect(openSqlite({ path, ...APP })).rejects.toThrow(`Cannot find the ${part}`);
        } finally {
          moved.part = undefined;
        }

        expect((await readFile(path)).equals(bytes)).toBe(true);
        expect(await readdir(join(folder, 'data'))).not.toContain('backups');
        const upgraded = await openSqlite({ path, ...APP });
        expect(upgraded.backupFile).toBeDefined();
        await upgraded.close();
      });
    },
  );
});
