import { isAbsolute } from 'node:path';

/** Mail settings passed to upstream through environment variables, never written to a file. */
export type MailVariable =
  | 'FDB_SMTP_HOST'
  | 'FDB_SMTP_PORT'
  | 'FDB_SMTP_SECURITY'
  | 'FDB_SMTP_USER'
  | 'FDB_SMTP_PASS'
  | 'FDB_IMAP_HOST'
  | 'FDB_IMAP_PORT'
  | 'FDB_IMAP_SECURITY'
  | 'FDB_IMAP_FOLDERS'
  | 'FDB_MAIL_CA_FILE';

/**
 * How the connection for reading mail is encrypted: from the start (`ssl`), or by STARTTLS before
 * the password is sent. Upstream has no unencrypted mode.
 */
export type ImapSecurity = 'ssl' | 'starttls';

export type MailEnvironment = Readonly<
  Partial<Record<Exclude<MailVariable, 'FDB_IMAP_SECURITY'>, string>> & {
    FDB_IMAP_SECURITY?: ImapSecurity;
  }
>;

export interface JobEnvironmentInput {
  /** Absolute path of the person's own folder. Becomes FDB_HOME. */
  readonly home: string;
  readonly mail: MailEnvironment;
  /** The few variables allowed through from the app's own environment. */
  readonly inherited: Readonly<Partial<Record<'PATH' | 'LANG' | 'LC_ALL' | 'TZ', string>>>;
}

/**
 * Builds the complete environment for one upstream subprocess (docs/design.md, Isolation rules,
 * rule 5). It starts empty and adds only what a job needs, so the app's own secrets are never
 * inherited. Upstream requires FDB_HOME to be an absolute path.
 */
export function buildJobEnvironment(input: JobEnvironmentInput): Record<string, string> {
  if (!isAbsolute(input.home)) {
    throw new Error('FDB_HOME must be an absolute path');
  }
  const env: Record<string, string> = { FDB_HOME: input.home };
  for (const [key, value] of Object.entries(input.inherited)) {
    env[key] = value;
  }
  checkImapSettings(input.mail);
  for (const [key, value] of Object.entries(input.mail)) {
    env[key] = value;
  }
  return env;
}

/**
 * Refuses a port or security mode that upstream would refuse, or read as "not set" (an empty one).
 * Settings come from storage, so the types alone do not prove them. The errors leave out the value,
 * which could be a password typed in the wrong field.
 */
function checkImapSettings(mail: Readonly<Record<string, unknown>>): void {
  if ('FDB_IMAP_PORT' in mail && !isPort(mail['FDB_IMAP_PORT'])) {
    throw new Error('FDB_IMAP_PORT must be a port number from 1 to 65535, or left out');
  }
  const security = mail['FDB_IMAP_SECURITY'];
  if ('FDB_IMAP_SECURITY' in mail && security !== 'ssl' && security !== 'starttls') {
    throw new Error('FDB_IMAP_SECURITY must be ssl or starttls, or left out');
  }
}

/** Only digits, so nothing else, such as a line break, can be passed on with the number. */
function isPort(value: unknown): boolean {
  return typeof value === 'string' && /^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= 65_535;
}
