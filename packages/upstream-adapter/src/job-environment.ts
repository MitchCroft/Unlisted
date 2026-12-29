import { isAbsolute } from 'node:path';
import type { MailSecurity } from '@unlisted/core';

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

/** The settings that say how a connection is encrypted. Upstream has no unencrypted mode either. */
type SecurityVariable = 'FDB_SMTP_SECURITY' | 'FDB_IMAP_SECURITY';

export type MailEnvironment = Readonly<
  Partial<
    Record<Exclude<MailVariable, SecurityVariable>, string> & Record<SecurityVariable, MailSecurity>
  >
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
  for (const [name, value] of Object.entries<unknown>(input.mail)) {
    env[name] = checkMailSetting(name, value);
  }
  return env;
}

interface Rule {
  readonly accepts: (value: string) => boolean;
  /** Completes "<setting> must ...". */
  readonly must: string;
}

const ANY_TEXT: Rule = {
  accepts: () => true,
  must: 'be text without line breaks or other control characters',
};
/** Only digits, so nothing else can be passed on with the number. */
const PORT: Rule = {
  accepts: (value) => /^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= 65_535,
  must: 'be a port number from 1 to 65535, or left out',
};
const SECURITY: Rule = {
  accepts: (value) => value === 'ssl' || value === 'starttls',
  must: 'be ssl or starttls, or left out',
};
/** With no name in the list, upstream reads no mail at all and does not say so. */
const FOLDERS: Rule = {
  accepts: (value) => value.split(',').some((name) => name.trim() !== ''),
  must: 'name at least one folder, or be left out',
};

/** The only mail settings that a job gets. */
const MAIL_RULES: Readonly<Record<MailVariable, Rule>> = {
  FDB_SMTP_HOST: ANY_TEXT,
  FDB_SMTP_PORT: PORT,
  FDB_SMTP_SECURITY: SECURITY,
  FDB_SMTP_USER: ANY_TEXT,
  FDB_SMTP_PASS: ANY_TEXT,
  FDB_IMAP_HOST: ANY_TEXT,
  FDB_IMAP_PORT: PORT,
  FDB_IMAP_SECURITY: SECURITY,
  FDB_IMAP_FOLDERS: FOLDERS,
  FDB_MAIL_CA_FILE: ANY_TEXT,
};

/** Control characters, the two line separators, and half characters, which would arrive changed. */
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

/**
 * Settings come from storage, so the types alone do not prove them. The errors name the setting and
 * leave out the value: it can be the password, also in another field by mistake.
 */
function checkMailSetting(name: string, value: unknown): string {
  if (!isMailVariable(name)) {
    throw new Error(
      /^FDB_[A-Z_]+$/.test(name)
        ? `${name} is not a mail setting that a job may get`
        : 'There is a mail setting with a name that a job may not get',
    );
  }
  const rule = MAIL_RULES[name];
  if (typeof value !== 'string' || !rule.accepts(value)) {
    throw new Error(`${name} must ${rule.must}`);
  }
  if (HIDDEN.test(value)) throw new Error(`${name} must ${ANY_TEXT.must}`);
  return value;
}

function isMailVariable(name: string): name is MailVariable {
  return Object.hasOwn(MAIL_RULES, name);
}
