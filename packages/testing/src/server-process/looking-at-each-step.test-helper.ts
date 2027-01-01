import { join } from 'node:path';
import { asPersonId } from '@unlisted/core';
import { expect } from 'vitest';
import { across } from './sending-across-processes.test-helper.js';
import { MAIL, type Place } from './sending-at-each-step.test-helper.js';
import {
  lettersIn,
  ToolOnDisk,
  writeCompanies,
  writeMailbox,
  type MailOfCompany,
} from './tool-on-disk.test-helper.js';

const [ALPHA, BRAVO, CHARLIE] = ['req-00000001', 'req-00000002', 'req-00000003'];

/** One mail of each, so that one that is told twice shows. */
const MAILS: readonly MailOfCompany[] = [
  { mailId: '<c@example.org>', ref: ALPHA, kind: 'received', text: 'We got it.' },
  { mailId: '<a@example.org>', ref: BRAVO, kind: 'unclear', text: 'What is this?' },
  { mailId: '<b@example.org>', ref: CHARLIE, kind: 'done', text: 'It is gone.' },
];
/** All that the person gets to know, whatever happened in between. */
const KNOWN = {
  replies: [
    `${ALPHA} received: We got it.`,
    `${BRAVO} unclear: What is this?`,
    `${CHARLIE} done: It is gone.`,
  ],
  told: [
    `action_needed unclear ${BRAVO}`,
    `reply_received requests ${ALPHA}`,
    `reply_received requests ${CHARLIE}`,
  ],
};

/**
 * A look for replies on the made-up tool. It is done once for each of its steps (`every`), and its process
 * is killed there. Then a second look follows. Gives how many replies were known after each end.
 */
export async function lookingAtEachStep(
  place: Place,
): Promise<{ readonly steps: number; readonly known: ReadonlySet<number> }> {
  const known = new Set<number>();
  for (let at = 0; ; at += place.every) {
    const folder = place.folderFor();
    const deliverTo = join(folder, 'delivered');
    const it = await across({
      ...{ folder, deliverTo, mail: MAIL, start: place.start },
      databaseUrl: await place.databaseFor(folder),
      write: (home) => {
        writeMailbox(deliverTo, MAILS);
        writeCompanies(
          home,
          [ALPHA, BRAVO, CHARLIE].map((ref, index) => ({
            ...{ ref, name: `Company ${String(index + 1)}` },
            letters: [{ text: 'First', state: 'sent', id: `<sent-${ref}@example.org>` }],
          })),
        );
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
      await it.look();
      const isOver = (await it.runUntil({ how: 'SIGKILL', at })) === 'done';
      const where = `killed at step ${String(at)}: ${it.steps().at(-1) ?? ''}\n${it.output()}`;
      const { look, replies } = await it.answers();
      known.add(replies.length);
      // It is noted when it begins, and again at its end. Only that one lets a reminder go.
      const noted = it.steps().filter((step) => step.endsWith('after looks.save')).length;
      expect([look !== undefined, look?.gotToEnd === true], where).toEqual([noted > 0, noted > 1]);
      await it.recover();
      await it.look();
      expect(await it.runUntil(), where).toBe('done');
      const after = await it.answers();
      expect({ replies: after.replies, told: after.told }, where).toEqual(KNOWN);
      expect(after.look?.gotToEnd, where).toBe(true);
      if (isOver) return { steps: at, known };
    } finally {
      await it.close();
    }
  }
}
