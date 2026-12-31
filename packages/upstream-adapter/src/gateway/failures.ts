import type { MailProblem } from '@unlisted/core';
import type { ToolResult } from '../mcp/index.js';

/** Why sending or reading mail stopped, for the result and for the log. */
export interface MailFailure {
  readonly stopped: MailProblem;
  /** In the app's words. Upstream's own quote the mail server, an address or a path. */
  readonly reason: string;
  /** The mail server's reply code, the number of a system error, or its name. */
  readonly code?: number | string;
}

export interface SendingFailure extends MailFailure {
  /**
   * What it means for the letter that was next.
   *
   * - `untouched`: it did not go, and the trouble is not with this letter.
   * - `not-taken`: it did not go.
   * - `unclear`: the mail server may have taken it.
   */
  readonly letter: 'untouched' | 'not-taken' | 'unclear';
  /**
   * How many letters went or bounced in this call, as upstream counts them. It counts each one before it
   * saves it. When it cannot save, what it says after that can be about something else, because the mail
   * server's answer to the end of the connection takes the place of the error.
   */
  readonly recorded: number;
}

/** Ends the work on a mailbox. The one who catches it logs it, and makes a result of it. */
export class MailStop extends Error {
  /** The log gets what it may know about `cause` as well (`describeError`). */
  constructor(
    readonly failure: MailFailure | SendingFailure,
    options?: { readonly cause: unknown },
  ) {
    super(failure.reason, options);
    this.name = 'MailStop';
  }
}

/** Reasons that sending mail and the check before it share, so that both say the same. */
export const MAIL_WORDS = {
  certificate: 'the certificate of the mail server cannot be verified',
  login: 'the mail server refused the login',
  passwordCharacters: 'the password has a character that upstream cannot sign in with',
  loginForNow: 'the mail server does not take the login for now',
  notOffered: 'the mail server does not offer the encryption or the login that upstream uses',
  noConnection: 'there is no connection to the mail server',
  lost: 'the connection to the mail server was lost',
  limit: 'the mail server takes no more letters for now',
  sender: 'the mail server does not take letters from this person',
  goOn: 'the mail server refused to go on',
} as const;

const BUSY = "another run of upstream holds the person's folder";
const {
  certificate: CERTIFICATE,
  login: LOGIN,
  loginForNow: LOGIN_FOR_NOW,
  notOffered: NOT_OFFERED,
  noConnection: NO_CONNECTION,
  lost: LOST,
} = MAIL_WORDS;
const DISK = 'upstream could not save: the disk is full or read-only';
const OWN_ERROR = 'upstream stopped with an error of its own';

/** No name, no route or no answer. Python gives these only while it sets up a connection. */
const CONNECTING =
  /^(?:\[Errno (?:-[235]|101|104|110|111|113)\] |timed out\b|_ssl\.c:\d+: The handshake |\[SSL\b)/;
const NO_ROOM = /^\[Errno (?:28|30|122)\] /;
const NOT_TRUSTED =
  /^(?:Could not verify the mail server certificate|\[SSL: CERTIFICATE_VERIFY_FAILED\])/;
/** It says this before it connects. */
const PASSWORD_CHARACTERS = /^That mail password has a character this tool cannot sign in with/;
const HELD = /^Another run of this tool is still working/;
/** The one provider that upstream itself refuses, because it takes no passwords. */
const NO_PASSWORDS = /^Outlook\.com, Hotmail and Live mailboxes take only/;

/** What the server answered to a login, as Python prints it: the code and the words, and no more. */
const LOGIN_REFUSED = /^\(53[0458], b(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\)$/s;

/**
 * Upstream calls each temporary answer to a letter a sending limit, and quotes the mail server. This is
 * for those that name no limit, such as "Domain not found".
 */
const POSTPONED =
  /^Your email provider stopped sending: it limits how many emails you may send, and said "(?:(?!limit|begrenzt|quota|\brate\b|too many|exceed|throttl).)*"\. That email did not go out/is;
const FOR_NOW =
  'the mail server does not take this letter for now, because of its address or by its own rules';

type Row = readonly [says: RegExp, stopped: MailProblem, reason: string];

/** By how upstream's text begins. Order counts. */
const SENDING: readonly (readonly [...Row, letter: SendingFailure['letter']])[] = [
  [HELD, 'busy', BUSY, 'untouched'],
  [NOT_TRUSTED, 'bad-certificate', CERTIFICATE, 'untouched'],
  [LOGIN_REFUSED, 'wrong-password', LOGIN, 'untouched'],
  [PASSWORD_CHARACTERS, 'wrong-password', MAIL_WORDS.passwordCharacters, 'untouched'],
  // Upstream says this only when the server's answer to the login was a temporary one or named a limit.
  [/^Your email provider refused that password/, 'sending-limit', LOGIN_FOR_NOW, 'untouched'],
  [POSTPONED, 'refused-for-now', FOR_NOW, 'not-taken'],
  [/^Your email provider stopped sending/, 'sending-limit', MAIL_WORDS.limit, 'not-taken'],
  [
    /^One or more source or delivery addresses require internationalized email support/,
    'address-not-supported',
    "the mail server cannot send to the address of a letter, or from the person's own",
    'not-taken',
  ],
  // Only the refusal of a sender has a third part: that address.
  [
    /^\(5\d\d, b(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"), ['"]/s,
    'sender-refused',
    MAIL_WORDS.sender,
    'untouched',
  ],
  [/^\(5\d\d, b['"]/, 'interrupted', MAIL_WORDS.goOn, 'untouched'],
  [
    /^(?:(?:STARTTLS|SMTP AUTH) extension not supported|No suitable authentication method)/,
    'server-unreachable',
    NOT_OFFERED,
    'untouched',
  ],
  [NO_PASSWORDS, 'server-unreachable', NOT_OFFERED, 'untouched'],
  [CONNECTING, 'server-unreachable', NO_CONNECTION, 'untouched'],
  [
    /^Your mail server refused \d+ letters in a row/,
    'interrupted',
    'the mail server refused several letters in a row',
    'untouched',
  ],
  // The second one says that nothing after the refused letter was tried. The next one was.
  [
    /^(?:Connection unexpectedly closed|Server not connected|please run connect\(\) first)/,
    'server-unreachable',
    LOST,
    'unclear',
  ],
  [/^Your mail server refused a letter with "/, 'server-unreachable', LOST, 'unclear'],
  // It saves after each letter that the server took.
  [NO_ROOM, 'disk-full', DISK, 'unclear'],
];

/** What it means that `fdb_send` did not get to the end. */
export function sendingFailure(reason: string): SendingFailure {
  const { text, recorded, code } = parts(reason);
  const row = SENDING.find(([says]) => says.test(text));
  if (row === undefined) {
    return { stopped: 'interrupted', reason: OWN_ERROR, letter: 'unclear', recorded, ...code };
  }
  const [says, stopped, means, letter] = row;
  // After the first letter there is no new connection, so then this is something else.
  const isOdd = says === CONNECTING && recorded > 0;
  return { stopped, reason: means, letter: isOdd ? 'unclear' : letter, recorded, ...code };
}

const READING: readonly Row[] = [
  [HELD, 'busy', BUSY],
  [NOT_TRUSTED, 'bad-certificate', CERTIFICATE],
  [PASSWORD_CHARACTERS, 'wrong-password', MAIL_WORDS.passwordCharacters],
  // What is left when STARTTLS fails. The certificate is the likely reason.
  [/^\[Errno 9\] /, 'bad-certificate', 'the connection to the mail server cannot be encrypted'],
  [/^The mailbox refused STARTTLS/, 'server-unreachable', NOT_OFFERED],
  [NO_PASSWORDS, 'server-unreachable', NOT_OFFERED],
  [CONNECTING, 'server-unreachable', NO_CONNECTION],
  [/^(?:The (?:read|write) operation|cannot read from) timed out/, 'server-unreachable', LOST],
  [NO_ROOM, 'disk-full', DISK],
];

/** With each of these, upstream ends while it still waits for the folder or for the mailbox. */
const BEFORE_IT_SAVES: ReadonlySet<MailProblem> = new Set([
  'busy',
  'bad-certificate',
  'server-unreachable',
  'wrong-password',
]);

/**
 * Whether `fdb_check_inbox` ended before it saved, for sure. It saves once, after all mail. Any other
 * failure can also come after that, for example from a page that it writes then.
 */
export const savedNothing = (result: ToolResult): boolean =>
  !result.ok && BEFORE_IT_SAVES.has(readingFailure(result.reason).stopped);

/** What it means that `fdb_check_inbox` did not get to the end. */
export function readingFailure(reason: string): MailFailure {
  const { text, code } = parts(reason);
  const [, saidNo] = /^Your mailbox said no \((.*)\)\. It wants an app password/s.exec(text) ?? [];
  if (saidNo !== undefined) return mailboxSaidNo(saidNo);
  const row = READING.find(([says]) => says.test(text));
  if (row === undefined) return { stopped: 'mailbox-not-read', reason: OWN_ERROR, ...code };
  return { stopped: row[1], reason: row[2], ...code };
}

/**
 * Upstream gives every error of the mail connection as "Your mailbox said no", and adds that it wants an
 * app password. What it quotes is the server's answer to the login, its last words before it hung up, or
 * an error of Python, and nothing says which. So this goes by the words, and only words about the login
 * make it a wrong password.
 */
function mailboxSaidNo(quoted: string): MailFailure {
  // Before Python 3.13 these are bytes.
  const [, command, words = ''] = /^(?:command: (.+?) => )?(?:b['"])?(.*)$/s.exec(quoted) ?? [];
  const isAboutLogin = command === undefined || command === 'LOGIN';
  const [, stopped, reason] =
    SAID_NO.find(
      ([says, what]) => says.test(words) && (isAboutLogin || what !== 'wrong-password'),
    ) ?? HUNG_UP;
  return { stopped, reason };
}

const HUNG_UP: Row = [/^/, 'server-unreachable', LOST];
const SAID_NO: readonly Row[] = [
  // The code says it for sure, whatever the words around it are.
  [/\[AUTHENTICATIONFAILED\]/i, 'wrong-password', LOGIN],
  [/^(?:\* |invalid greeting|socket error|server not IMAP4)/, 'server-unreachable', LOST],
  [
    /^(?:TLS not supported|Couldn't establish TLS|LOGIN command error)/,
    'server-unreachable',
    NOT_OFFERED,
  ],
  [
    /^(?:[A-Z]+ command error|got more than |unexpected )/,
    'mailbox-not-read',
    'the mail server and upstream do not understand each other',
  ],
  [
    /\[(?:UNAVAILABLE|LIMIT|INUSE|SERVERBUG|CONTACTADMIN)\]|too many|temporar|try again/i,
    'server-unreachable',
    LOGIN_FOR_NOW,
  ],
  [/disconnect|inactiv|\bidle\b|time[d -]*out|clos(?:e|ing)\b|shut/i, 'server-unreachable', LOST],
  [/authenticat|credential|password|log[- ]?in\b|no such user/i, 'wrong-password', LOGIN],
];

/** Upstream says first how many letters it recorded in this call, and whether it knows the error. */
function parts(reason: string): {
  readonly text: string;
  readonly recorded: number;
  readonly code: Pick<MailFailure, 'code'>;
} {
  const [begun = '', recorded = '0'] =
    /^(\d+) (?:recorded before stopping\. |sent and recorded, then it stopped: )/.exec(reason) ??
    [];
  const text = reason.slice(begun.length).replace(/^(?:It failed|That did not work): /, '');
  const [, reply, system] = /^(?:\((\d{3}),|\[Errno (-?\d{1,3})\])/.exec(text) ?? [];
  const code = reply ?? system;
  return {
    text,
    recorded: Number(recorded),
    code: code === undefined ? {} : { code: Number(code) },
  };
}
