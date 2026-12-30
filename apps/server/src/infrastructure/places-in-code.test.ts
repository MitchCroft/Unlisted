import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { placesInCode } from './places-in-code.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const HERE = 'apps/server/src/infrastructure/places-in-code.test.ts';

/** An error whose stack is this text after its message. */
function withStack(...steps: readonly string[]): Error {
  return Object.assign(new Error('x'), { stack: ['Error: x', ...steps].join('\n') });
}

describe('[logging] the places in the app’s own code where an error happened', () => {
  it('are the files and lines of a real error, from the step that made it outwards', () => {
    const make = (): Error => new Error('made-up-marker');
    const places = placesInCode(make());
    // Vitest itself is on the stack too, and is not the app's own code.
    expect(places).toEqual([
      expect.stringMatching(new RegExp(`^${HERE}:\\d+$`)),
      expect.stringMatching(new RegExp(`^${HERE}:\\d+$`)),
    ]);
    const [first, second] = places.map((place) => Number(place.split(':')[1]));
    expect(Number(second) - Number(first)).toBe(1);
  });

  it.each([
    ['a function', `    at stop (${ROOT}apps/server/src/main.ts:12:3)`],
    ['no name', `    at ${ROOT}apps/server/src/main.ts:12:3`],
    ['a step that was waited for', `    at async stop (${ROOT}apps/server/src/main.ts:12:3)`],
    ['an address', `    at stop (${pathToFileURL(ROOT).href}apps/server/src/main.ts:12:3)`],
  ])('are found for %s', (_what, step) => {
    expect(placesInCode(withStack(step))).toEqual(['apps/server/src/main.ts:12']);
  });

  it.each([
    ['a package', `${ROOT}node_modules/fastify/fastify.js`],
    ['a package of a part of the app', `${ROOT}apps/server/src/node_modules/x/x.ts`],
    ['Node itself', 'node:internal/process/task_queues'],
    ['a file somewhere else', '/made-up/apps/server/src/main.ts'],
    ['a file that is not there', `${ROOT}apps/server/src/made-up-marker.ts`],
    ['a file that is no code', `${ROOT}apps/server/src/../package.json`],
    ['a way out of the code', `${ROOT}apps/server/src/../src/main.ts`],
    ['a folder', `${ROOT}apps/server/src/http`],
  ])('leave out %s', (_what, file) => {
    expect(placesInCode(withStack(`    at x (${file}:12:3)`))).toEqual([]);
  });

  const step = `    at x (${ROOT}apps/server/src/main.ts:999999:1)`;
  it.each([
    ['a file of the app', `made-up-marker\n${step}`],
    ['nothing else', `\n${step}\n${step}`],
    ['a file that is not there', `x\n    at x (${ROOT}apps/server/src/made-up-marker.ts:1:1)`],
    ['no line', `x\n    at x (${ROOT}apps/server/src/main.ts:made-up-marker)`],
  ])('hold nothing of a message that looks like a step with %s', (_what, message) => {
    const places = placesInCode(new Error(message));
    expect(places).toEqual([expect.stringMatching(new RegExp(`^${HERE}:\\d+$`))]);
    expect(places).not.toContain('apps/server/src/main.ts:999999');
  });

  it('hold nothing of a name that looks like a step either', () => {
    class Odd extends Error {
      override get name(): string {
        return `made-up-marker\n${step}`;
      }
    }
    expect(placesInCode(new Odd('x'))).toEqual([expect.stringContaining(HERE)]);
  });

  it.each(['another one', 'Error', 'made-up'])(
    'are none when the stack was made with another message than the one of now: %s',
    (message) => {
      const error = new Error(`made-up-marker\n${step}`);
      expect(error.stack).toContain('999999');
      error.message = message;
      expect(placesInCode(error)).toEqual([]);
    },
  );

  it('are at most ten, the last ones', () => {
    const steps = Array.from(
      { length: 30 },
      (_, line) => `    at x (${ROOT}apps/server/src/main.ts:${String(line)}:1)`,
    );
    const places = placesInCode(withStack(...steps));
    expect(places).toHaveLength(10);
    expect(places.at(-1)).toBe('apps/server/src/main.ts:29');
  });

  it.each([
    ['nothing', undefined],
    ['a text', `    at x (${ROOT}apps/server/src/main.ts:12:3)`],
    ['an error without a stack', Object.assign(new Error('x'), { stack: undefined })],
    ['an error with something else there', Object.assign(new Error('x'), { stack: { split: 1 } })],
    [
      'an error that cannot be asked',
      new Proxy(new Error('x'), { get: () => expect.fail('made-up failure') }),
    ],
  ])('are none for %s', (_what, thrown) => {
    expect(placesInCode(thrown)).toEqual([]);
  });

  it('are found quickly, however long the message is', () => {
    const from = performance.now();
    expect(placesInCode(withStack(`    at (${'(/'.repeat(500_000)}`))).toEqual([]);
    expect(performance.now() - from).toBeLessThan(2_000);
  });
});
