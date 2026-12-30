import { access, constants } from 'node:fs/promises';
import {
  checkMailPassword,
  checkMailSettings,
  UpstreamError,
  type MailboxLogin,
  type MailServer,
} from '@unlisted/core';
import type { MailEnvironment } from '../job-environment.js';
import { codeOf } from '../state/state-file.js';
import { refused } from './decisions-refusal.js';

/**
 * What a job gets to reach one mailbox. Upstream has a choice of its own for each setting that is left
 * out. So all of them are here, except which folders to read, where that choice is the wanted one. The
 * type fails to compile when one is missing.
 */
export type MailboxVariables = Required<Omit<MailEnvironment, 'FDB_IMAP_FOLDERS'>> &
  Pick<MailEnvironment, 'FDB_IMAP_FOLDERS'>;

/**
 * `certificates` is a file with the certificates that mail servers are checked against, beside those
 * of the system. Upstream's error for a file that it cannot read is the one for a server that it does
 * not trust, so this looks at the file first.
 *
 * No error here repeats a setting: any of them can be the password, typed in the wrong field.
 */
export async function mailVariables(
  { settings: given, password }: MailboxLogin,
  certificates: string,
): Promise<MailboxVariables> {
  const checked = checkMailSettings(given);
  if (!checked.ok) {
    const fields = [...new Set(checked.problems.map(({ field }) => field))];
    throw refused(`these mail settings cannot be used: ${fields.join(', ')}`);
  }
  const secret = password.reveal();
  if (!checkMailPassword(secret).ok) throw refused('the saved mail password cannot be used');
  try {
    await access(certificates, constants.R_OK);
  } catch (error) {
    throw new UpstreamError(
      'disk',
      `The app cannot read its file with the certificates for mail servers (${codeOf(error) ?? 'unknown error'})`,
    );
  }

  const { username, sending, reading, mailboxes } = checked.settings;
  return {
    FDB_SMTP_HOST: hostOf(sending),
    FDB_SMTP_PORT: String(sending.port),
    FDB_SMTP_SECURITY: sending.security,
    FDB_SMTP_USER: username,
    FDB_SMTP_PASS: secret,
    FDB_IMAP_HOST: hostOf(reading),
    FDB_IMAP_PORT: String(reading.port),
    FDB_IMAP_SECURITY: reading.security,
    // Without a password of its own, reading uses the one for sending.
    FDB_IMAP_USER: username,
    FDB_MAIL_CA_FILE: certificates,
    // The check refuses a name with a comma in it.
    ...(mailboxes === undefined ? {} : { FDB_IMAP_FOLDERS: mailboxes.join(',') }),
  };
}

/** Upstream wants an IPv6 address in square brackets. */
const hostOf = ({ host }: MailServer): string => (host.includes(':') ? `[${host}]` : host);
