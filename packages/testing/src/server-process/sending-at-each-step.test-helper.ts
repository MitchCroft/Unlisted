import { join } from 'node:path';
import { asPersonId, type MailSettings } from '@unlisted/core';
import { expect } from 'vitest';
import { across, type Needs } from './sending-across-processes.test-helper.js';
import type { SendingProcess } from './sending-in-own-process.test-helper.js';
import { companies, lettersIn, ToolOnDisk, writeCompanies } from './tool-on-disk.test-helper.js';

export const MAIL: MailSettings = {
  username: 'zoe@example.org',
  sending: { host: 'localhost', port: 1, security: 'starttls' },
  reading: { host: 'localhost', port: 2, security: 'ssl' },
};

export interface Place {
  readonly folderFor: () => string;
  readonly databaseFor: (folder: string) => Promise<string>;
  readonly start: Needs['start'];
  /** Leaves out steps in between. */
  readonly every: number;
  /** Such as `LETTERS_A_DAY`, until the process ends. */
  readonly settings?: Needs['settings'];
}

/** So many at the same time. */
const AT_ONCE = 4;

/**
 * A send of two first letters and an answer, with a letter that was left out, on the made-up tool. It is
 * done once for each of its steps (`every`), and its process ends there. Then the person answers and goes on.
 */
export async function sendingAtEachStep(
  how: NonNullable<SendingProcess['end']>['how'],
  place: Place,
): Promise<{
  readonly steps: number;
  readonly results: ReadonlySet<string>;
  /** How many of those in doubt can have gone at most, where any is. */
  readonly atMost: ReadonlySet<number | undefined>;
}> {
  const [results, atMost] = [new Set<string>(), new Set<number | undefined>()];
  let next = 0;
  let last = Infinity;
  const one = async (at: number): Promise<void> => {
    const folder = place.folderFor();
    const deliverTo = join(folder, 'delivered');
    const it = await across({
      ...{ folder, deliverTo, mail: MAIL, start: place.start },
      databaseUrl: await place.databaseFor(folder),
      settings: place.settings ?? {},
      write: (home) => {
        writeCompanies(home, companies(3, 1));
      },
      readRecord: (home) =>
        new ToolOnDisk({
          ...{ folders: { open: () => Promise.resolve(home) }, delivered: deliverTo },
          runs: { starts: () => undefined, ended: () => undefined },
          step: () => Promise.resolve(),
        }).readRecord(asPersonId('')),
      delivered: () => lettersIn(deliverTo),
    });
    try {
      expect(await it.approve(1)).toMatch(/^[0-9a-f-]{36}$/);
      const isOver = (await it.runUntil({ how, at })) === 'done';
      if (isOver) last = Math.min(last, at);
      const where = `step ${String(at)}: ${it.steps().at(-1) ?? ''}`;
      try {
        await it.recover();
        const { gone, inDoubt } = await it.compare();
        results.add(`${String(gone)} went, ${String(inDoubt)} in doubt`);
        if (inDoubt > 0) atMost.add(await it.atMost());
        await it.finish();
      } catch (error) {
        throw new Error(`After ${how} at ${where}\n${it.output()}`, { cause: error });
      }
    } finally {
      await it.close();
    }
  };
  const some = async (): Promise<void> => {
    while (next < last) {
      const at = next;
      next += place.every;
      await one(at);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, some));
  return { steps: last, results, atMost };
}
