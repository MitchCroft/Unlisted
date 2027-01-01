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
/** What the person is told, whatever happened in between. */
const TOLD = [
  `action_needed unclear ${BRAVO}`,
  `reply_received requests ${ALPHA}`,
  `reply_received requests ${CHARLIE}`,
];

/**
 * How many of the mails nobody can vouch for any more: the tool had read them, and the app had not noted yet
 * whether the tool doubted one.
 */
function unknownAfter(steps: readonly string[]): number {
  const isOver = steps.findIndex((step) => step.endsWith('after gateway.readReplies'));
  const isNoted =
    isOver !== -1 && steps.slice(isOver).some((step) => step.endsWith('after replies.add'));
  return isNoted
    ? 0
    : steps.filter((step) => step.endsWith('after a reply is written down')).length;
}

/**
 * A look for replies on the made-up tool. It is done once for each of its steps (`every`), and its process
 * is killed there. Then a second look follows, after which every reply is known, and has its text unless nobody
 * can vouch for it. Gives how many replies were known after each end, and how many of them got no text.
 */
export async function lookingAtEachStep(
  place: Place,
): Promise<Record<'known' | 'withoutText', ReadonlySet<number>> & { readonly steps: number }> {
  const [known, withoutText] = [new Set<number>(), new Set<number>()];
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
      const unknown = unknownAfter(it.steps());
      withoutText.add(unknown);
      await it.recover();
      await it.look();
      expect(await it.runUntil(), where).toBe('done');
      const after = await it.answers();
      const expected = MAILS.map(({ kind, ref, text }, index) =>
        [`${ref} ${kind}:`, index < unknown ? 'not-fetched' : text].join(' '),
      );
      expect({ replies: after.replies, told: after.told }, where).toEqual({
        ...{ replies: expected, told: TOLD },
      });
      expect(after.look?.gotToEnd, where).toBe(true);
      if (isOver) return { steps: at, known, withoutText };
    } finally {
      await it.close();
    }
  }
}
