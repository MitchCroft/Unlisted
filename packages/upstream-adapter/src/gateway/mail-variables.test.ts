import { Secret, type MailboxLogin, type MailSettings } from '@unlisted/core';
import { EVERY_BROKER, HELD } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { MARKER_PASSWORD } from './every-method.test-helper.js';
import { mailVariables } from './mail-variables.js';
import { failureOf, person, ScriptedUpstream } from './scripted-upstream.test-helper.js';

const CERTIFICATES = '/dev/null';
const SETTINGS: MailSettings = {
  username: 'zoe@example.org',
  sending: { host: 'smtp.example.org', port: 587, security: 'starttls' },
  reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
};
const login = (settings: Partial<MailSettings> = {}, password = MARKER_PASSWORD): MailboxLogin => ({
  settings: { ...SETTINGS, ...settings },
  password: new Secret(password),
});

describe('[isolation-rule-5] the mail settings of a job', () => {
  it('are all there, for sending and for reading, so that upstream chooses none itself', async () => {
    expect(await mailVariables(login(), CERTIFICATES)).toEqual({
      FDB_SMTP_HOST: 'smtp.example.org',
      FDB_SMTP_PORT: '587',
      FDB_SMTP_SECURITY: 'starttls',
      FDB_SMTP_USER: 'zoe@example.org',
      FDB_SMTP_PASS: MARKER_PASSWORD,
      FDB_IMAP_HOST: 'imap.example.org',
      FDB_IMAP_PORT: '993',
      FDB_IMAP_SECURITY: 'ssl',
      FDB_IMAP_USER: 'zoe@example.org',
      FDB_MAIL_CA_FILE: CERTIFICATES,
    });
  });

  it('name the folders to read only when the person chose them', async () => {
    expect(
      await mailVariables(login({ mailboxes: ['inbox', 'Entwürfe'] }), CERTIFICATES),
    ).toMatchObject({ FDB_IMAP_FOLDERS: 'INBOX,Entwürfe' });
  });

  it('have square brackets around an IPv6 address', async () => {
    const server = { host: '::1', port: 1143, security: 'starttls' } as const;
    expect(
      await mailVariables(login({ sending: server, reading: server }), CERTIFICATES),
    ).toMatchObject({ FDB_SMTP_HOST: '[::1]', FDB_IMAP_HOST: '[::1]' });
  });

  it.each([
    [
      'STARTTLS on another machine',
      login({ reading: { ...SETTINGS.reading, security: 'starttls' } }),
    ],
    ['no folder to read', login({ mailboxes: [] })],
    [
      'the password as the name of the server',
      login({ sending: { ...SETTINGS.sending, host: `${MARKER_PASSWORD} ` + '!' } }),
    ],
    ['a password that no server can take', login({}, `${MARKER_PASSWORD}\n`)],
  ])('are refused with %s, by an error that repeats nothing of them', async (_what, mailbox) => {
    const error = await failureOf(mailVariables(mailbox, CERTIFICATES));
    expect(error).toMatchObject({ name: 'UpstreamError', problem: 'refused' });
    expect(String(error)).not.toContain(MARKER_PASSWORD);
    expect(error).not.toHaveProperty('cause');
  });

  it('are not given out while the app cannot read its certificates', async () => {
    const error = await failureOf(mailVariables(login(), '/nowhere/marker.pem'));
    expect(error).toMatchObject({ problem: 'disk' });
    expect(String(error)).toContain('ENOENT');
    expect(String(error)).not.toContain('marker');
  });

  it('go into the environment of a job that sends or reads mail, and into nothing else', async (test) => {
    for (const method of ['sendQueued', 'readReplies'] as const) {
      const scripted = new ScriptedUpstream(test.onTestFinished, {
        fdb_check_inbox: () => ({ ok: true, value: { replies: [] } }),
      });
      const { gateway } = scripted;
      const { waiting } = await gateway.readRecord(person);
      const options = { approved: waiting, acceptFirstLetterWarning: true, chosen: EVERY_BROKER };
      if (method === 'sendQueued') await gateway.sendQueued(person, login(), options, HELD);
      else await gateway.readReplies(person, login(), HELD);
      expect(scripted.job?.mail).toEqual(await mailVariables(login(), CERTIFICATES));
      expect(JSON.stringify(scripted.calls)).not.toContain(MARKER_PASSWORD);
      expect(scripted.logger.contains(MARKER_PASSWORD)).toBe(false);
    }
  });
});
