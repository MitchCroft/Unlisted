import {
  FakeClock,
  FakeCredentialRepository,
  RecordingLogger,
  sendingWorld,
  testHash,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { CredentialReader } from '../credentials/credential-reader.js';
import { asJobId } from '../ids.js';
import { storeMailTest } from '../mailbox/mail-test-result.js';
import type { StoredMailConnection } from '../ports/credential-repository.js';
import { StoredMailboxesToLookInto } from './stored-mailboxes-to-look-into.js';
import { UnclearMail } from './unclear-mail.js';

const { MAILBOX_ID, MAIL_SETTINGS, NOW, PASSED, PASSWORD, box, zoe } = sendingWorld;

const stored: StoredMailConnection = {
  ...{ id: MAILBOX_ID, personId: zoe, kind: 'smtp', preset: undefined, settings: MAIL_SETTINGS },
  ...{ lastTest: PASSED, sealedSecret: 'sealed' },
};

async function open(more: Partial<StoredMailConnection> = {}, meanwhile = {}) {
  const repository = new FakeCredentialRepository();
  await repository.addMailConnection({ ...stored, ...more });
  const reader = new CredentialReader(repository, box, new RecordingLogger());
  const find = repository.findMailConnection.bind(repository);
  repository.findMailConnection = async (...given) => {
    await repository.replaceMailConnection({ ...stored, ...more, ...meanwhile });
    return find(...given);
  };
  return new StoredMailboxesToLookInto(repository, reader, testHash).open(zoe);
}

describe('[mail-connection] the mailbox that is looked into for replies', () => {
  it('is opened when it has passed its test', async () => {
    const opened = await open();
    expect(opened?.login.settings).toEqual(MAIL_SETTINGS);
    expect(opened?.login.password.reveal()).toBe(PASSWORD);
  });

  const failed = { state: 'failed', about: 'reading', problem: 'wrong-password' } as const;
  it.each([
    ['is not tested', undefined],
    ['was changed since its test', storeMailTest({ state: 'never', refused: 0 }, NOW)],
    ['was refused once', storeMailTest({ ...failed, refused: 1 }, NOW)],
    ['passed after too many refusals', storeMailTest({ state: 'passed', refused: 2 }, NOW)],
    ['has a result that cannot be read', { at: NOW, result: 'passed' }],
  ])('is not opened when it %s', async (_what, lastTest) => {
    expect(await open({ lastTest })).toBeUndefined();
    // Also when that is so only from right before its password was read.
    expect(await open({}, { lastTest })).toBeUndefined();
  });

  it('is another one with another account, server or choice of folders', async () => {
    const same = (await open())?.fingerprint;
    expect(same).toBeDefined();
    expect((await open({ sealedSecret: 'sealed again' }))?.fingerprint).toBe(same);
    const reading = { ...MAIL_SETTINGS.reading, host: 'mail.example.net' };
    for (const settings of [
      { ...MAIL_SETTINGS, username: 'other@example.org' },
      { ...MAIL_SETTINGS, reading },
      { ...MAIL_SETTINGS, mailboxes: ['INBOX', 'Spam'] },
    ]) {
      expect((await open({ settings }))?.fingerprint).not.toBe(same);
    }
  });
});

describe('[replies] the subjects that are kept in memory', () => {
  it('are of one look, and not without end', () => {
    const mail = new UnclearMail(new FakeClock(NOW));
    const [job, other] = [asJobId('one'), asJobId('two')];
    mail.keep(
      zoe,
      job,
      Array.from({ length: 500 }, () => 'x'.repeat(5_000)),
    );
    expect(mail.of(zoe, job)?.join('').length).toBe(100 * 300);
    expect(mail.of(zoe, other)).toBeUndefined();
    mail.forget(zoe);
    expect(mail.of(zoe, job)).toBeUndefined();
  });
});
