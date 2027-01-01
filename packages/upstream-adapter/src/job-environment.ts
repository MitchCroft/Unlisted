import { isAbsolute } from 'node:path';
import type { CheckedAddresses, MailSecurity } from '@unlisted/core';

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
  | 'FDB_IMAP_USER'
  | 'FDB_IMAP_FOLDERS'
  | 'FDB_MAIL_CA_FILE';

/** The settings that say how a connection is encrypted. Upstream has no unencrypted mode either. */
type SecurityVariable = 'FDB_SMTP_SECURITY' | 'FDB_IMAP_SECURITY';

export type MailEnvironment = Readonly<
  Partial<
    Record<Exclude<MailVariable, SecurityVariable>, string> & Record<SecurityVariable, MailSecurity>
  >
>;

/** The only variables that a job gets from the app's own environment. */
const INHERITED = ['PATH', 'LANG', 'LC_ALL', 'TZ'] as const;

/**
 * Upstream can move mail into folders that it makes in the mailbox. People agreed to an app that only reads
 * there, so every job says no, whatever upstream itself would do and whatever is saved in the folder.
 */
const LEAVES_MAIL_ALONE = { FDB_SORT: 'off' } as const;

export interface JobEnvironmentInput {
  /** Absolute path of the person's own folder. Becomes FDB_HOME. */
  readonly home: string;
  readonly mail: MailEnvironment;
  /**
   * What `MailServerCheck` gave for the mail servers in `mail`. The job can connect to these addresses and
   * to no others, so without them it reaches no mail server. Its launcher reads this, and upstream never.
   */
  readonly mailAddresses?: CheckedAddresses;
  /** Can be the app's whole environment: everything but the few allowed variables is left out. */
  readonly inherited: Readonly<Partial<Record<(typeof INHERITED)[number], string>>>;
}

/**
 * Builds the complete environment for one upstream subprocess (docs/design.md, Isolation rules,
 * rule 5). It starts empty and adds only what a job needs, so the app's own secrets are never
 * inherited. Upstream requires FDB_HOME to be an absolute path.
 */
export function buildJobEnvironment(input: JobEnvironmentInput): Record<string, string> {
  const home = checkValue('FDB_HOME', input.home, ANY_TEXT);
  if (!isAbsolute(home)) {
    throw new Error('FDB_HOME must be an absolute path');
  }
  const env: Record<string, string> = { FDB_HOME: home, ...LEAVES_MAIL_ALONE };
  for (const name of INHERITED) {
    const value = input.inherited[name];
    if (value !== undefined) env[name] = checkValue(name, value, ANY_TEXT);
  }
  for (const [name, value] of Object.entries<unknown>(input.mail)) {
    env[name] = checkMailSetting(name, value);
  }
  if (input.mailAddresses !== undefined) {
    env['UNLISTED_MAIL_ADDRESSES'] = JSON.stringify(input.mailAddresses);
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
  FDB_IMAP_USER: ANY_TEXT,
  FDB_IMAP_FOLDERS: FOLDERS,
  FDB_MAIL_CA_FILE: ANY_TEXT,
};

/** Control characters, the two line separators, and half characters, which would arrive changed. */
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

/** Settings come from storage, so the types alone do not prove them. */
function checkMailSetting(name: string, value: unknown): string {
  if (!isMailVariable(name)) {
    throw new Error(
      /^FDB_[A-Z_]+$/.test(name)
        ? `${name} is not a mail setting that a job may get`
        : 'There is a mail setting with a name that a job may not get',
    );
  }
  return checkValue(name, value, MAIL_RULES[name]);
}

/**
 * The errors name the variable and leave out the value: it can be the password, also in another
 * field by mistake, or the path of a person's folder.
 */
function checkValue(name: string, value: unknown, rule: Rule): string {
  if (typeof value !== 'string' || !rule.accepts(value)) {
    throw new Error(`${name} must ${rule.must}`);
  }
  if (HIDDEN.test(value)) throw new Error(`${name} must ${ANY_TEXT.must}`);
  return value;
}

function isMailVariable(name: string): name is MailVariable {
  return Object.hasOwn(MAIL_RULES, name);
}
