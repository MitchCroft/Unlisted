import { FakeClock, FakeMailboxLookRepository, sendingWorld } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asJobId } from '../ids.js';
import type { MailboxAsStored } from '../mailbox/connected-mailbox.js';
import { MayRemind } from './fresh-look.js';

const { MAIL_SETTINGS, PASSED, zoe } = sendingWorld;
const NOW = new Date('2027-03-03T12:00:00Z');
const CONNECTED: MailboxAsStored = {
  ...{ settings: MAIL_SETTINGS, secretState: 'stored', lastTest: PASSED },
};
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 60 * 60_000);

/** Whether reminders may be written for Zoe, whose last look was like this. */
async function mayRemind(given: Partial<Parameters<typeof withAll>[0]> = {}): Promise<boolean> {
  const look = { startedAt: ago(0.1), gotToEnd: true };
  return withAll({ mailbox: CONNECTED, sendsByHand: false, look, lookedMyself: false, ...given });
}

async function withAll({
  mailbox,
  sendsByHand,
  look,
  lookedMyself,
}: {
  readonly mailbox: MailboxAsStored | undefined;
  readonly sendsByHand: boolean;
  readonly look: { readonly startedAt: Date; readonly gotToEnd: boolean } | undefined;
  readonly lookedMyself: boolean;
}): Promise<boolean> {
  const looks = new FakeMailboxLookRepository();
  if (look !== undefined) {
    const jobId = asJobId('job-1');
    const rest = { whyNot: undefined, newReplies: 0, unclearMail: 0, hadMore: false };
    await looks.save(zoe, { jobId, ...look, ...rest });
    if (lookedMyself) await looks.lookedMyself(zoe, jobId, NOW);
  }
  const mailboxes = {
    listMailConnections: () => Promise.resolve(mailbox === undefined ? [] : [mailbox]),
  };
  return new MayRemind({ looks, mailboxes, clock: new FakeClock(NOW) }).of({
    id: zoe,
    sendsByHand,
  });
}

describe('[schedule] whether the app may write reminders by itself', () => {
  it('may after a look that got to its end not long ago', async () => {
    expect(await mayRemind()).toBe(true);
    expect(await mayRemind({ look: { startedAt: ago(12), gotToEnd: true } })).toBe(true);
  });

  it('may not when the replies were read too long ago, or with a clock that was wrong', async () => {
    expect(await mayRemind({ look: { startedAt: ago(12.01), gotToEnd: true } })).toBe(false);
    expect(await mayRemind({ look: { startedAt: ago(-24 * 365), gotToEnd: true } })).toBe(false);
  });

  it('may not when nobody has looked, or the look failed or was cut off', async () => {
    expect(await mayRemind({ look: undefined })).toBe(false);
    const failed = { startedAt: ago(0.1), gotToEnd: false };
    expect(await mayRemind({ look: failed })).toBe(false);
    // That is for the reminders of somebody who presses a button.
    expect(await mayRemind({ look: failed, lookedMyself: true })).toBe(false);
  });

  it('may for somebody who sends by hand and has no mailbox, and not for others without one', async () => {
    expect(await mayRemind({ sendsByHand: true, look: undefined, mailbox: undefined })).toBe(true);
    expect(await mayRemind({ look: undefined, mailbox: undefined })).toBe(false);
  });

  it('may not once the mailbox is not connected any more, also when a look was good', async () => {
    const reconnect: MailboxAsStored = { ...CONNECTED, secretState: 'reconnect' };
    expect(await mayRemind({ mailbox: reconnect, sendsByHand: true })).toBe(false);
  });
});
