import { asRequestRef, Secret, type FoundMail, type MailboxLogin } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { FakeReplyTextReader } from './fake-reply-text-reader.js';
import { NEVER_STOPS } from './never-stops.js';

const reading = { host: 'mail.example.org', port: 993, security: 'ssl' } as const;
const mailbox: MailboxLogin = {
  settings: { username: 'zoe@example.org', sending: { ...reading, port: 465 }, reading },
  password: new Secret('marker'),
};
const MAIL: FoundMail = {
  ...{ mailId: '<1@example.net>', withThisId: 1, outcome: 'read', receivedAt: undefined },
  ...{ ref: asRequestRef('req-1a2b3c4d'), senderAddress: 'a@example.net' },
  content: { sender: '', subject: '', text: 'Hello', isCut: false, hasAttachments: false },
};
const question = { mailIds: ['<2@example.net>', MAIL.mailId], letters: [] };

describe('[mail-contract] FakeReplyTextReader', () => {
  it('finds what a test put in, and keeps the question without the password', async () => {
    const reader = new FakeReplyTextReader();
    reader.mails.set(MAIL.mailId, [MAIL]);
    const nothing = { mailId: '<2@example.net>', withThisId: 0, outcome: 'not-read' };
    expect(await reader.read(mailbox, question, NEVER_STOPS)).toEqual({
      foldersNotFound: [],
      mails: [{ ...nothing, because: 'not-found' }, MAIL],
    });
    expect(reader.asked).toEqual([question]);

    reader.look = {
      foldersNotFound: [],
      stopped: { problem: 'wrong-password', reason: 'refused' },
    };
    const { mails } = await reader.read(mailbox, question, NEVER_STOPS);
    expect(mails).toMatchObject([{ because: 'not-reached' }, { because: 'not-reached' }]);
    expect(await reader.signIn(mailbox, NEVER_STOPS)).toEqual(reader.look);
    expect(reader.signedIn).toBe(1);
  });

  it('does nothing when it is told to stop', async () => {
    const reader = new FakeReplyTextReader();
    const stop = AbortSignal.abort();
    const refusal = { problem: 'not-finished' };
    await expect(reader.read(mailbox, question, stop)).rejects.toMatchObject(refusal);
    await expect(reader.signIn(mailbox, stop)).rejects.toMatchObject(refusal);
    expect([reader.asked, reader.signedIn]).toEqual([[], 0]);
  });
});
