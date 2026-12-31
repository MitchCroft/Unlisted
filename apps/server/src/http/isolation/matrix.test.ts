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

  // A refusal looks the same whether the gate or something behind it says no, and both have to.
  it('has the same routes for admins only as the server declares', async () => {
    const world = await worlds.open();
    const { declaredRoutes } = world.app;
    await world.close();
    const declared = declaredRoutes
      .filter(({ access, method }) => access === 'admin' && method !== 'HEAD')
      .map(({ method, url }) => `${method} ${url}`);
    const listed = Object.entries(ENTRIES).filter(([, { who }]) => who === 'admin');
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.sort()).toEqual(listed.map(([name]) => name).sort());
  });
});

describe('[isolation-rule-2] who may use each route, and what they get', () => {
  it.each(Object.entries(ENTRIES))('%s', { timeout: MATRIX_TIME_LIMIT_MS }, async (name, entry) => {
    expect(await problemsOf(name, entry, worlds)).toEqual([]);
  });
});
