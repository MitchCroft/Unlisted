import { isAbsolute } from 'node:path';

/** Mail settings passed to upstream through environment variables, never written to a file. */
export type MailVariable =
  | 'FDB_SMTP_HOST'
  | 'FDB_SMTP_PORT'
  | 'FDB_SMTP_SECURITY'
  | 'FDB_SMTP_USER'
  | 'FDB_SMTP_PASS'
  | 'FDB_IMAP_HOST'
  | 'FDB_IMAP_FOLDERS'
  | 'FDB_MAIL_CA_FILE';

export type MailEnvironment = Readonly<Partial<Record<MailVariable, string>>>;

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
  for (const [key, value] of Object.entries(input.mail)) {
    env[key] = value;
  }
  return env;
}
