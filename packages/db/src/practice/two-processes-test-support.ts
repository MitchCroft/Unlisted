import { once, type EventEmitter } from 'node:events';
import { asPracticeRound } from '@unlisted/core';
import { eq, ne } from 'drizzle-orm';
import { expect } from 'vitest';
import type { AppDatabase, SqliteAppDatabase } from '../open-database.js';
import { seedPeople } from '../requests/test-support.js';
import { createPracticeSwitch } from './index.js';
import { practiceEntry } from './practice-switch-contract.js';
import { ann, owner } from './test-support.js';

const ROUNDS = 40;
const aMoment = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A process that runs `claim-in-own-process.ts` on the same database. Only a test may start one. */
type OtherProcess = EventEmitter & { kill(): boolean };

/**
 * Some times over, this process switches practice mode on while the other one starts one job after the other.
 * Either a job is going on and the switch is refused, or it is on and no job starts until it is off.
 */
export async function switchedOnWhileClaimed(
  database: AppDatabase,
  child: OtherProcess,
): Promise<void> {
  const practice = createPracticeSwitch(database, { now: () => new Date() });
  // The two databases have the same tables, so the SQLite types describe the Postgres ones too.
  const { db, schema } = database as SqliteAppDatabase;
  const { job } = schema;
  const said: unknown[] = [];
  const begun = async () => (await db.select().from(job).where(ne(job.state, 'queued'))).length;
  const running = async () => (await db.select().from(job).where(eq(job.state, 'running'))).length;
  let refused = 0;
  try {
    await seedPeople(database, [[ann, owner]]);
    expect(await once(child, 'message')).toEqual(['ready', undefined]);
    child.on('message', (message) => said.push(message));
    for (let number = 0; number < ROUNDS; number += 1) {
      const name = String(number).padStart(12, '0');
      const round = asPracticeRound(`5b0e3a52-1c55-4d0a-9d3e-${name}`);
      for (;;) {
        const result = await practice.switchOn(
          round,
          practiceEntry('practice-mode-on', `on${name}`),
        );
        if (result === 'switched-on') break;
        expect(result).toBe('jobs-open');
        refused += 1;
        await aMoment(refused % 2);
      }
      const before = await begun();
      expect(await running()).toBe(0);
      // Long enough for several tries of the other one.
      await aMoment(8);
      expect(await begun()).toBe(before);
      const off = practiceEntry('practice-mode-off', `off${name}`);
      expect(await practice.switchOff(round, off, [])).toEqual({ leftOut: 0 });
      // It goes on where it was.
      await expect.poll(begun, { interval: 1, timeout: 10_000 }).toBeGreaterThan(before);
    }
    // Both happened, or nothing was tried.
    expect(refused).toBeGreaterThan(0);
    expect(said).toEqual([]);
  } finally {
    child.kill();
  }
}
