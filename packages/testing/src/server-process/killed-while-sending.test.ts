import { fork } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lookingAtEachStep } from './looking-at-each-step.test-helper.js';
import { cleanUp, emptyFolder } from './server-process.test-helper.js';
import type { SendingProcess } from './sending-in-own-process.test-helper.js';
import { sendingAtEachStep } from './sending-at-each-step.test-helper.js';

const ENTRY = fileURLToPath(new URL('./sending-in-own-process.test-helper.ts', import.meta.url));

/**
 * What the removal tool has written down is known after a crash. The letter that was at the mail server at
 * that moment is not, and neither is any after it.
 */
const IN_THE_MIDDLE = [
  '0 went, 3 in doubt',
  '1 went, 3 in doubt',
  '1 went, 2 in doubt',
  '2 went, 2 in doubt',
  '2 went, 1 in doubt',
  '3 went, 1 in doubt',
];

const place = {
  folderFor: () => emptyFolder(),
  databaseFor: (folder: string) => Promise.resolve(`sqlite:${join(folder, 'unlisted.db')}`),
  start: (given: SendingProcess) => {
    const child = fork(ENTRY, [JSON.stringify(given)], {
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { PATH: process.env['PATH'] },
    });
    cleanUp.push(() => child.kill('SIGKILL'));
    return child;
  },
};

describe('[failure-contract] [replies] a look for replies whose process is killed', () => {
  it('at any step loses no reply and tells of none twice', async () => {
    const { known, steps, withoutText } = await lookingAtEachStep({ ...place, every: 1 });
    expect(steps).toBeGreaterThan(30);
    // Really before, in the middle and after it.
    expect([...known].sort()).toEqual([0, 3]);
    expect([...withoutText].sort()).toEqual([0, 1, 2, 3]);
  }, 300_000);
});

describe('[failure-contract] a send whose process ends', () => {
  // An app that is killed has no time for anything. One that is told to stop saves what it can.
  it.each(['SIGKILL', 'SIGTERM'] as const)(
    'by %s at any step never makes a letter go twice, or be called sent when it is not',
    async (how) => {
      const seen = await sendingAtEachStep(how, {
        // One that is told to stop goes on for a moment, so steps after one another show the same.
        every: how === 'SIGKILL' ? 1 : 3,
        ...place,
      });
      expect(seen.steps).toBeGreaterThan(30);
      // Really in the middle, and before and after it.
      expect([...seen.results]).toEqual(
        expect.arrayContaining(['0 went, 0 in doubt', '3 went, 0 in doubt']),
      );
      const inDoubt = [...seen.results].filter((each) => !each.endsWith(' 0 in doubt'));
      if (how === 'SIGKILL') expect(inDoubt.sort()).toEqual([...IN_THE_MIDDLE].sort());
      // It saved what became of each, so there is nothing to ask.
      else expect(inDoubt).toEqual([]);
      // The day has room for all three. `compare` holds each number against what the mail server got.
      if (how === 'SIGKILL') expect([...seen.atMost].sort()).toEqual([1, 2, 3]);
    },
    300_000,
  );

  it('by SIGKILL never has more letters gone than the page says, when the day has room for few', async () => {
    const settings = { LETTERS_A_DAY: '2' };
    const seen = await sendingAtEachStep('SIGKILL', { ...place, every: 2, settings });
    // The answer and one first letter could go, and another first letter waits for another day.
    expect([...seen.atMost].sort()).toEqual([0, 1, 2]);
    expect([...seen.results].filter((each) => each.startsWith('3 went'))).toEqual([]);
  }, 300_000);
});
