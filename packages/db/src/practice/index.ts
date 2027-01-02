import type { Clock, PracticeLook, PracticeSwitch } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresPracticeSwitch } from './postgres-practice-switch.js';
import { SqlitePracticeSwitch } from './sqlite-practice-switch.js';

/**
 * The switch of practice mode in an open database. `../index.ts` does not give it away yet: nobody can switch
 * it on before everything around it is built (#371).
 */
export function createPracticeSwitch(database: AppDatabase, clock: Clock): PracticeSwitch {
  return database.dialect === 'sqlite'
    ? new SqlitePracticeSwitch(database.db, clock)
    : new PostgresPracticeSwitch(database.db, clock);
}

/** Only what the database says about practice mode. For the composition root only. */
export function createPracticeLook(database: AppDatabase): PracticeLook {
  // No clock is asked for that.
  const practice = createPracticeSwitch(database, { now: () => new Date(Number.NaN) });
  return { read: () => practice.read() };
}
