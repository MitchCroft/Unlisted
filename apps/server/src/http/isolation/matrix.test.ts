import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gapsIn, problemsOf } from './check-route.test-helper.js';
import { ENTRIES } from './entries.test-helper.js';
import { MATRIX_TIME_LIMIT_MS, makeWorlds, type Worlds } from './world.test-helper.js';

let worlds: Worlds;
beforeAll(async () => {
  worlds = await makeWorlds();
}, MATRIX_TIME_LIMIT_MS);
afterAll(() => worlds.remove());

describe('[endpoint-coverage] the access matrix', () => {
  it('has every route of the server, and no other', async () => {
    const world = await worlds.open();
    const { declaredRoutes } = world.app;
    await world.close();
    expect(gapsIn(ENTRIES, declaredRoutes)).toEqual([]);
  });
});

describe('[isolation-rule-2] who may use each route, and what they get', () => {
  it.each(Object.entries(ENTRIES))('%s', { timeout: MATRIX_TIME_LIMIT_MS }, async (name, entry) => {
    expect(await problemsOf(name, entry, worlds)).toEqual([]);
  });
});
