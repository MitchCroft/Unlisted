import { isSameMachine, parseServerName } from './server-name.js';
import { FIELD_NAMES, PROBLEMS } from './strings.js';

/**
 * How the connection to a mail server is encrypted: from the start (`ssl`), or by STARTTLS before
 * the password is sent. There is no unencrypted mode.
 */
export type MailSecurity = 'ssl' | 'starttls';

export interface MailServer {
  /** A name or an IP address. An IPv6 address has no brackets. */
  readonly host: string;
  readonly port: number;
  readonly security: MailSecurity;
}

/**
 * How to reach a person's mailbox. Sending and reading share one login. There is no place for the
 * password: `Secret` holds it, and it is stored apart. (An alias, not an interface, so that it can
 * be stored as a record.)
 */
export type MailSettings = Readonly<{
  username: string;
  sending: MailServer;
  reading: MailServer;
  /**
   * The mailboxes to read, INBOX included. Left out, these are the inbox and what the server marks
   * as junk. A request must not call this `folders`: the access gate takes that for a file path.
   */
  mailboxes?: readonly string[];
}>;

export type MailSettingsField =
  | 'settings'
  | 'username'
  | 'sending'
  | 'reading'
  | `${'sending' | 'reading'}.${keyof MailServer}`
  | 'mailboxes';

export interface MailSettingsProblem {
  readonly field: MailSettingsField;
  /** For the person: names the field and says what to do, and never repeats what was typed. */
  readonly message: string;
}

export type MailSettingsCheck =
  | { readonly ok: true; readonly settings: MailSettings }
  | { readonly ok: false; readonly problems: readonly MailSettingsProblem[] };

/**
 * Checks mail settings from a request or from storage. Use only the settings it returns: they are
 * tidied, and hold nothing but the fields of `MailSettings`. An address that no server can help is
 * a matter for `presetForAddress`.
 *
 * Owner's decision on #162: STARTTLS for reading mail is offered only when the mail server is on the
 * same machine. Every other server is read with SSL/TLS from the start.
 */
export function checkMailSettings(input: unknown): MailSettingsCheck {
  const problems: MailSettingsProblem[] = [];
  const report: Report = (field, problem) => {
    problems.push({ field, message: `${FIELD_NAMES[field]}: ${PROBLEMS[problem]}` });
  };

  const fields = readFields(input, SETTINGS_FIELDS, 'settings', report);
  if (fields === undefined) return { ok: false, problems };
  const username = checkUsername(fields['username'], report);
  const sending = checkServer('sending', fields['sending'], report);
  const reading = checkServer('reading', fields['reading'], report);
  const mailboxes = checkMailboxes(fields['mailboxes'], report);

  if (
    problems.length > 0 ||
    username === undefined ||
    sending === undefined ||
    reading === undefined
  ) {
    return { ok: false, problems };
  }
  return {
    ok: true,
    settings: { username, sending, reading, ...(mailboxes === undefined ? {} : { mailboxes }) },
  };
}

type Report = (field: MailSettingsField, problem: keyof typeof PROBLEMS) => void;

const SETTINGS_FIELDS: readonly string[] = [
  'username',
  'sending',
  'reading',
  'mailboxes',
] satisfies (keyof MailSettings)[];
const SERVER_FIELDS: readonly string[] = [
  'host',
  'port',
  'security',
] satisfies (keyof MailServer)[];

/** Refuses names that are not known, so that a password or a misspelt field is not dropped silently. */
function readFields(
  value: unknown,
  known: readonly string[],
  field: 'settings' | 'sending' | 'reading',
  report: Report,
): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    report(field, 'notSettings');
    return undefined;
  }
  if (!Object.keys(value).every((name) => known.includes(name))) report(field, 'unknownField');
  return { ...value };
}

function checkServer(
  name: 'sending' | 'reading',
  value: unknown,
  report: Report,
): MailServer | undefined {
  const fields = readFields(value, SERVER_FIELDS, name, report);
  if (fields === undefined) return undefined;
  const { host: typedHost, port, security } = fields;

  const text = checkText(typedHost, `${name}.host`, 'host', report);
  const host = text === undefined ? undefined : parseServerName(text);
  if (text !== undefined && host === undefined) report(`${name}.host`, 'host');

  const portIsValid = isPort(port);
  if (!portIsValid) report(`${name}.port`, 'port');

  if (security !== 'ssl' && security !== 'starttls') {
    report(`${name}.security`, 'security');
    return undefined;
  }
  if (host === undefined) return undefined;
  if (name === 'reading' && security === 'starttls' && !isSameMachine(host)) {
    report('reading.security', 'starttlsElsewhere');
  }
  return portIsValid ? { host, port, security } : undefined;
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535;
}

function checkUsername(value: unknown, report: Report): string | undefined {
  const name = checkText(value, 'username', 'noUsername', report);
  // Logging in fails with a letter outside ASCII, and on many versions of Python with a space.
  if (name === undefined || /^[!-~]+$/.test(name)) return name;
  report('username', 'usernameCharacters');
  return undefined;
}

function checkMailboxes(value: unknown, report: Report): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    report('mailboxes', 'noMailboxes');
    return undefined;
  }
  const names = new Set<string>();
  for (const item of value as readonly unknown[]) {
    const name = checkText(item, 'mailboxes', 'mailboxName', report);
    if (name === undefined) return undefined;
    if (name.includes(',')) {
      // The list is passed on as one text, with commas between the names.
      report('mailboxes', 'mailboxName');
      return undefined;
    }
    // Mail servers take this one name in any letter case.
    names.add(name.toUpperCase() === 'INBOX' ? 'INBOX' : name);
  }
  if (!names.has('INBOX')) report('mailboxes', 'noInbox');
  return [...names];
}

/** Text without the spaces around it. Hidden characters are looked for first, or trim would drop some. */
function checkText(
  value: unknown,
  field: MailSettingsField,
  whenMissing: keyof typeof PROBLEMS,
  report: Report,
): string | undefined {
  if (typeof value === 'string' && /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(value)) {
    report(field, 'controlCharacter');
    return undefined;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (text !== '') return text;
  report(field, whenMissing);
  return undefined;
}
