import {
  FakeCredentialRepository,
  RecordingLogger,
  sendingWorld,
  testHash,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { CredentialReader } from '../credentials/credential-reader.js';
import { storeMailTest } from '../mailbox/mail-test-result.js';
import type { StoredMailConnection } from '../ports/credential-repository.js';
import { connectionFingerprint } from './fingerprints.js';
import { StoredMailboxes } from './stored-mailboxes.js';

const { MAILBOX, MAILBOX_ID, MAIL_SETTINGS, NOW, PASSED, PASSWORD, box, zoe } = sendingWorld;

const stored: StoredMailConnection = {
  ...{ id: MAILBOX_ID, personId: zoe, kind: 'smtp', preset: undefined, settings: MAIL_SETTINGS },
  ...{ lastTest: PASSED, sealedSecret: 'sealed' },
};

async function connected(more: Partial<StoredMailConnection> = {}) {
  const repository = new FakeCredentialRepository();
  await repository.addMailConnection({ ...stored, ...more });
  const reader = new CredentialReader(repository, box, new RecordingLogger());
  return { repository, mailboxes: new StoredMailboxes(repository, reader, testHash) };
}

describe('[mail-connection] the mailbox that letters go from', () => {
  it('is opened when it is the one that was approved and has passed its test', async () => {
    const { mailboxes } = await connected();
    const opened = await mailboxes.open(zoe, MAILBOX);
    expect(opened).toMatchObject({ fingerprint: MAILBOX, login: { settings: MAIL_SETTINGS } });
    expect(opened?.login.password.reveal()).toBe(PASSWORD);
    expect(await mailboxes.open(zoe, testHash.sha256('other'))).toBeUndefined();
  });

  const failed = { state: 'failed', about: 'reading', problem: 'wrong-password' } as const;
  it.each([
    ['is not tested', undefined],
    ['was changed since its test', storeMailTest({ state: 'never', refused: 0 }, NOW)],
    ['was refused once', storeMailTest({ ...failed, refused: 1 }, NOW)],
    ['was refused twice', storeMailTest({ ...failed, refused: 2 }, NOW)],
    ['did not answer in its test', storeMailTest({ ...failed, problem: 'busy', refused: 0 }, NOW)],
    // Nothing writes this. The number alone is enough.
    ['passed after too many refusals', storeMailTest({ state: 'passed', refused: 2 }, NOW)],
    ['has a result that cannot be read', { at: NOW, result: 'passed' }],
  ])('is not opened when it %s', async (_what, lastTest) => {
    const { mailboxes } = await connected({ lastTest });
    expect(await mailboxes.open(zoe, MAILBOX)).toBeUndefined();
  });

  it('goes by what is read with the password, and not by the look before that', async () => {
    const { mailboxes, repository } = await connected();
    const find = repository.findMailConnection.bind(repository);
    const meanwhile = async (more: Partial<StoredMailConnection>) => {
      repository.findMailConnection = async (...given) => {
        await repository.replaceMailConnection({ ...stored, ...more });
        return find(...given);
      };
      const opened = await mailboxes.open(zoe, MAILBOX);
      await repository.replaceMailConnection(stored);
      return opened;
    };
    expect(await meanwhile({ lastTest: undefined })).toBeUndefined();
    // Then the name is the one of the settings that would be used, so the send sees that it is another.
    const settings = { ...MAIL_SETTINGS, username: 'other@example.org' };
    const opened = await meanwhile({ settings });
    expect(opened?.login.settings).toEqual(settings);
    expect(opened?.fingerprint).toBe(connectionFingerprint({ id: MAILBOX_ID, settings }, testHash));
    expect(opened?.fingerprint).not.toBe(MAILBOX);
  });
});
