import type { Socket } from 'node:net';
import { createServer } from 'node:tls';
import type { ImapMessage } from './imap-mailbox.js';
import { ImapFolder, parseFetchItems, parseSearch } from './imap-mailbox.js';
import type { ImapToken } from './imap-syntax.js';
import { ImapSyntaxError, parseNumberSet, parseTokens, quote, word } from './imap-syntax.js';
import { LineConnection } from './line-connection.js';
import { LoopbackListener } from './loopback-listener.js';
import { createSelfSignedCertificate } from './self-signed-certificate.js';
import type { MailLogin } from './smtp-test-server.js';

export type { ImapMessage } from './imap-mailbox.js';

export interface FakeImapServerOptions {
  readonly inbox?: readonly ImapMessage[];
  readonly spam?: readonly ImapMessage[];
  /** Name of the spam folder. Defaults to Gmail's English name. */
  readonly spamFolder?: string;
  /** When set, any other login is refused. By default every login is accepted. */
  readonly login?: MailLogin;
  /**
   * Whether a client can make folders and move messages, as with most providers. For tests which show that
   * nobody does. Then it says that it has MOVE (RFC 6851).
   */
  readonly takesChanges?: boolean;
}

/**
 * A local mailbox with an inbox and a spam folder that serves scripted replies over TLS.
 *
 * Written from RFC 3501, not from observed behaviour: the research had no IMAP server, so nothing
 * here records how upstream reads mail. It covers reading only (LIST, STATUS, SELECT, EXAMINE,
 * SEARCH, FETCH and their UID forms) and answers BAD to everything else. With `takesChanges` it knows
 * CREATE, SUBSCRIBE and UID MOVE too.
 */
export class FakeImapServer {
  /** The address the server is really bound to. */
  readonly host: string;
  readonly port: number;

  private constructor(
    private readonly listener: LoopbackListener,
    private readonly folders: readonly ImapFolder[],
    private readonly heard: readonly string[],
    private readonly account: { login: MailLogin | undefined },
    /** The self-signed certificate a client has to trust. */
    readonly certificatePem: string,
    readonly spamFolder: string,
  ) {
    this.host = listener.address.address;
    this.port = listener.address.port;
  }

  static async start(options: FakeImapServerOptions = {}): Promise<FakeImapServer> {
    const spamFolder = options.spamFolder ?? '[Gmail]/Spam';
    const inbox = new ImapFolder('INBOX', '\\HasNoChildren');
    const spam = new ImapFolder(spamFolder, '\\HasNoChildren \\Junk');
    for (const message of options.inbox ?? []) inbox.add(message);
    for (const message of options.spam ?? []) spam.add(message);

    const folders = [inbox, spam];
    const heard: string[] = [];
    const account = { login: options.login };
    const { certificatePem, privateKeyPem } = createSelfSignedCertificate();
    const server = createServer({ cert: certificatePem, key: privateKeyPem }, (socket) => {
      new ImapSession(socket, folders, account.login, heard, options.takesChanges === true)
        .run()
        .catch(() => {
          socket.destroy();
        });
    });
    return new FakeImapServer(
      await LoopbackListener.listen(server),
      folders,
      heard,
      account,
      certificatePem,
      spamFolder,
    );
  }

  /** Adds a message, as if a reply had just arrived. */
  deliver(folderName: string, message: ImapMessage): void {
    this.folder(folderName).add(message);
  }

  /** Whoever signs in from now on needs this one, as if somebody had changed it at their mail provider. */
  changePassword(password: string): void {
    const { login } = this.account;
    if (login === undefined) throw new Error('This server takes every login');
    this.account.login = { ...login, password };
  }

  /** Takes out every message, as if somebody had moved them. */
  empty(folderName: string): void {
    this.folder(folderName).empty();
  }

  private folder(name: string): ImapFolder {
    const folder = findFolder(this.folders, name);
    if (folder === undefined) throw new Error(`No such folder: ${name}`);
    return folder;
  }

  stop(): Promise<void> {
    return this.listener.stop();
  }

  /** Every command of every client, without its tag. The password is in it. */
  get talk(): readonly string[] {
    return [...this.heard];
  }

  /** All that a client could change, to compare it from before and after. */
  get contents(): unknown {
    return structuredClone(this.folders.map(({ name, messages }) => ({ name, messages })));
  }
}

function findFolder(folders: readonly ImapFolder[], name: string): ImapFolder | undefined {
  // INBOX is the one name that ignores case.
  const wanted = name.toUpperCase() === 'INBOX' ? 'INBOX' : name;
  return folders.find((folder) => folder.name === wanted);
}

class ImapSession {
  private readonly connection: LineConnection;
  private loggedIn = false;
  private selected: { readonly folder: ImapFolder; readonly readOnly: boolean } | undefined;

  constructor(
    socket: Socket,
    private readonly folders: ImapFolder[],
    private readonly login: MailLogin | undefined,
    private readonly heard: string[],
    private readonly takesChanges: boolean,
  ) {
    this.connection = new LineConnection(socket);
  }

  async run(): Promise<void> {
    this.send('* OK Fake IMAP server ready');
    for (;;) {
      const text = await this.readCommand();
      if (text === undefined) return;
      const [tag = '*', name = '', ...rest] = text.split(' ');
      const command = name.toUpperCase();
      this.heard.push([name, ...rest].join(' '));
      try {
        this.send(`${tag} ${this.handle(command, parseTokens(rest.join(' ')))}`);
      } catch (error) {
        if (!(error instanceof ImapSyntaxError)) throw error;
        this.send(`${tag} BAD ${error.message}`);
      }
      if (command === 'LOGOUT') {
        this.connection.end();
        return;
      }
    }
  }

  /** Reads one command. Literals (`{5}` and then five bytes) become quoted strings. */
  private async readCommand(): Promise<string | undefined> {
    let command = '';
    for (;;) {
      const line = await this.connection.readLine();
      if (line === undefined) return undefined;
      const literal = /\{(\d+)(\+?)\}$/.exec(line);
      if (literal === null) return command + decodeUtf8(line);
      if (literal[2] === '') this.send('+ Ready for the literal');
      const bytes = await this.connection.readBytes(Number(literal[1]));
      if (bytes === undefined) return undefined;
      command += decodeUtf8(line.slice(0, literal.index)) + quote(bytes.toString('utf8'));
    }
  }

  /** Sends any untagged responses and returns the tagged result. */
  private handle(command: string, tokens: readonly ImapToken[]): string {
    switch (command) {
      case 'CAPABILITY':
        this.send(`* CAPABILITY IMAP4rev1${this.takesChanges ? ' MOVE' : ''}`);
        return 'OK CAPABILITY completed';
      case 'NOOP':
      case 'CHECK':
        if (this.selected !== undefined) this.sendExists(this.selected.folder);
        return `OK ${command} completed`;
      case 'LOGOUT':
        this.send('* BYE Logging out');
        return 'OK LOGOUT completed';
      case 'LOGIN':
        return this.logIn(word(tokens[0]), word(tokens[1]));
    }
    if (!this.loggedIn) throw new ImapSyntaxError('Log in first');
    switch (command) {
      case 'LIST':
        return this.list(word(tokens[0]) + word(tokens[1]));
      case 'STATUS':
        return this.status(word(tokens[0]), tokens[1]);
      case 'SELECT':
      case 'EXAMINE':
        return this.select(word(tokens[0]), command === 'EXAMINE');
      case 'CLOSE':
      case 'UNSELECT':
        this.openFolder();
        this.selected = undefined;
        return `OK ${command} completed`;
      case 'SEARCH':
        return this.search(tokens, false);
      case 'FETCH':
        return this.fetch(tokens, false);
      case 'UID': {
        const [subcommand, ...rest] = tokens;
        if (word(subcommand).toUpperCase() === 'SEARCH') return this.search(rest, true);
        if (word(subcommand).toUpperCase() === 'FETCH') return this.fetch(rest, true);
        if (word(subcommand).toUpperCase() === 'MOVE' && this.takesChanges) return this.move(rest);
        throw new ImapSyntaxError('Unsupported UID command');
      }
      case 'CREATE':
      case 'SUBSCRIBE':
        if (!this.takesChanges) break;
        if (command === 'CREATE') this.folders.push(new ImapFolder(word(tokens[0]), ''));
        return `OK ${command} completed`;
    }
    throw new ImapSyntaxError('Unsupported command');
  }

  private logIn(username: string, password: string): string {
    const expected = this.login;
    if (
      expected !== undefined &&
      (username !== expected.username || password !== expected.password)
    ) {
      return 'NO [AUTHENTICATIONFAILED] Invalid credentials';
    }
    this.loggedIn = true;
    return 'OK LOGIN completed';
  }

  private list(pattern: string): string {
    // `*` matches anything, `%` anything within one level of the folder tree.
    const expression = pattern
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replaceAll('*', '.*')
      .replaceAll('%', '[^/]*');
    for (const folder of this.folders) {
      if (new RegExp(`^${expression}$`, 'i').test(folder.name)) {
        this.send(`* LIST (${folder.attributes}) "/" ${quote(folder.name)}`);
      }
    }
    return 'OK LIST completed';
  }

  private status(name: string, items: ImapToken | undefined): string {
    if (items === undefined || typeof items === 'string') {
      throw new ImapSyntaxError('Expected a list of status items');
    }
    const folder = findFolder(this.folders, name);
    if (folder === undefined) return 'NO [NONEXISTENT] No such folder';
    const values = new Map([
      ['MESSAGES', folder.messages.length],
      ['RECENT', 0],
      ['UIDNEXT', folder.nextUid],
      ['UIDVALIDITY', 1],
      ['UNSEEN', folder.messages.filter((message) => !message.seen).length],
    ]);
    const answers = items.map((item) => {
      const key = word(item).toUpperCase();
      const value = values.get(key);
      if (value === undefined) throw new ImapSyntaxError('Unsupported status item');
      return `${key} ${String(value)}`;
    });
    this.send(`* STATUS ${quote(folder.name)} (${answers.join(' ')})`);
    return 'OK STATUS completed';
  }

  private select(name: string, readOnly: boolean): string {
    const folder = findFolder(this.folders, name);
    this.selected = undefined;
    if (folder === undefined) return 'NO [NONEXISTENT] No such folder';
    this.selected = { folder, readOnly };
    this.send('* FLAGS (\\Seen)');
    this.sendExists(folder);
    this.send('* 0 RECENT');
    this.send('* OK [UIDVALIDITY 1] UIDs are valid');
    this.send(`* OK [UIDNEXT ${String(folder.nextUid)}] Next UID`);
    return readOnly ? 'OK [READ-ONLY] EXAMINE completed' : 'OK [READ-WRITE] SELECT completed';
  }

  private search(tokens: readonly ImapToken[], byUid: boolean): string {
    const { folder } = this.openFolder();
    let criteria = tokens;
    const [first, charset] = tokens;
    if (typeof first === 'string' && first.toUpperCase() === 'CHARSET') {
      if (!['UTF-8', 'US-ASCII'].includes(word(charset).toUpperCase())) {
        return 'NO [BADCHARSET (UTF-8 US-ASCII)] Unsupported charset';
      }
      criteria = tokens.slice(2);
    }
    const found = folder.messages
      .filter(parseSearch(folder, criteria))
      .map((message) => ` ${String(byUid ? message.uid : message.sequence)}`);
    this.send(`* SEARCH${found.join('')}`);
    return 'OK SEARCH completed';
  }

  private fetch(tokens: readonly ImapToken[], byUid: boolean): string {
    const { folder, readOnly } = this.openFolder();
    const inSet = parseNumberSet(
      word(tokens[0]),
      byUid ? folder.largestUid : folder.messages.length,
    );
    const items = parseFetchItems(tokens[1], byUid);
    for (const message of folder.messages) {
      if (!inSet(byUid ? message.uid : message.sequence)) continue;
      if (!readOnly && items.some((item) => item.marksSeen)) message.seen = true;
      const answers = items.map((item) => item.render(message));
      this.send(`* ${String(message.sequence)} FETCH (${answers.join(' ')})`);
    }
    return 'OK FETCH completed';
  }

  private move([numbers, name]: readonly ImapToken[]): string {
    const { folder, readOnly } = this.openFolder();
    if (readOnly) return 'NO [READ-ONLY] Nothing was moved';
    const target = findFolder(this.folders, word(name));
    if (target === undefined) return 'NO [TRYCREATE] No such folder';
    const inSet = parseNumberSet(word(numbers), folder.largestUid);
    for (const place of folder.moveTo(target, ({ uid }) => inSet(uid))) {
      this.send(`* ${String(place)} EXPUNGE`);
    }
    return 'OK MOVE completed';
  }

  private openFolder(): { readonly folder: ImapFolder; readonly readOnly: boolean } {
    if (this.selected === undefined) throw new ImapSyntaxError('Select a folder first');
    return this.selected;
  }

  private sendExists(folder: ImapFolder): void {
    this.send(`* ${String(folder.messages.length)} EXISTS`);
  }

  /** Lines hold one character per byte, so that message content goes out byte for byte. */
  private send(line: string): void {
    this.connection.write(Buffer.from(`${line}\r\n`, 'latin1'));
  }
}

function decodeUtf8(latin1: string): string {
  return Buffer.from(latin1, 'latin1').toString('utf8');
}
