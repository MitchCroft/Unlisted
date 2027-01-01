import type { ImapToken } from './imap-syntax.js';
import {
  ImapSyntaxError,
  formatInternalDate,
  parseDay,
  parseNumberSet,
  quote,
  word,
} from './imap-syntax.js';
import { headerFields, headerValues, splitMessage } from './message-headers.js';

export interface ImapMessage {
  /** Headers, a blank line, then the body. Bare newlines are sent as CRLF. */
  readonly raw: string;
  /** When the mailbox received it (IMAP INTERNALDATE), which SINCE and BEFORE compare. */
  readonly receivedAt: Date;
}

export interface StoredMessage extends ImapMessage {
  /** Its place in the folder now. It changes when a message before it is moved away. */
  sequence: number;
  readonly uid: number;
  seen: boolean;
}

// UIDs start here, so a client that confuses them with sequence numbers fails visibly.
const FIRST_UID = 101;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One folder. */
export class ImapFolder {
  readonly messages: StoredMessage[] = [];
  /** A server never gives a number twice, also after its message is gone. */
  private added = 0;

  constructor(
    readonly name: string,
    readonly attributes: string,
  ) {}

  get nextUid(): number {
    return FIRST_UID + this.added;
  }

  get largestUid(): number {
    return this.nextUid - 1;
  }

  add(message: ImapMessage): void {
    this.messages.push({
      raw: message.raw.replace(/\r?\n/g, '\r\n'),
      receivedAt: message.receivedAt,
      sequence: this.messages.length + 1,
      uid: this.nextUid,
      seen: false,
    });
    this.added += 1;
  }

  empty(): void {
    this.messages.length = 0;
  }

  /** Moves the chosen messages to another folder, and gives the place that each had when it left. */
  moveTo(folder: ImapFolder, isChosen: (message: StoredMessage) => boolean): number[] {
    const left: number[] = [];
    for (const message of this.messages.filter(isChosen)) {
      const index = this.messages.indexOf(message);
      this.messages.splice(index, 1);
      this.messages.forEach((each, position) => {
        each.sequence = position + 1;
      });
      left.push(index + 1);
      folder.add(message);
    }
    return left;
  }
}

type Matcher = (message: StoredMessage) => boolean;

/** Turns search criteria into a test. Text is compared as sent, without decoding MIME parts. */
export function parseSearch(folder: ImapFolder, criteria: readonly ImapToken[]): Matcher {
  let position = 0;

  const next = (): ImapToken | undefined => criteria[position++];
  const argument = (): string => word(next());
  const day = (message: StoredMessage): number =>
    Math.floor(message.receivedAt.getTime() / DAY_MS) * DAY_MS;

  function contains(text: string): (value: string) => boolean {
    const wanted = text.toLowerCase();
    return (value) => value.toLowerCase().includes(wanted);
  }

  function header(name: string, text: string): Matcher {
    const matches = contains(text);
    return (message) => headerValues(message.raw, name).some(matches);
  }

  function parseKey(): Matcher {
    const token = next();
    if (token === undefined) throw new ImapSyntaxError('Missing search key');
    if (typeof token !== 'string') return parseSearch(folder, token);
    const key = token.toUpperCase();
    switch (key) {
      case 'ALL':
        return () => true;
      case 'SEEN':
        return (message) => message.seen;
      case 'UNSEEN':
        return (message) => !message.seen;
      case 'SINCE': {
        const date = parseDay(argument());
        return (message) => day(message) >= date;
      }
      case 'BEFORE': {
        const date = parseDay(argument());
        return (message) => day(message) < date;
      }
      case 'ON': {
        const date = parseDay(argument());
        return (message) => day(message) === date;
      }
      case 'FROM':
      case 'TO':
      case 'CC':
      case 'SUBJECT':
        return header(key, argument());
      case 'HEADER': {
        const name = argument();
        return header(name, argument());
      }
      case 'BODY': {
        const matches = contains(argument());
        return (message) => matches(splitMessage(message.raw).text);
      }
      case 'TEXT': {
        const matches = contains(argument());
        return (message) => matches(message.raw);
      }
      case 'UID': {
        const inSet = parseNumberSet(argument(), folder.largestUid);
        return (message) => inSet(message.uid);
      }
      case 'NOT': {
        const matches = parseKey();
        return (message) => !matches(message);
      }
      case 'OR': {
        const left = parseKey();
        const right = parseKey();
        return (message) => left(message) || right(message);
      }
      default: {
        const inSet = parseNumberSet(key, folder.messages.length);
        return (message) => inSet(message.sequence);
      }
    }
  }

  if (criteria.length === 0) throw new ImapSyntaxError('Missing search key');
  const matchers: Matcher[] = [];
  while (position < criteria.length) matchers.push(parseKey());
  return (message) => matchers.every((matches) => matches(message));
}

interface FetchItem {
  readonly marksSeen: boolean;
  readonly render: (message: StoredMessage) => string;
}

/** The content as an IMAP literal, holding one character per byte. */
function literal(label: string, content: Buffer): string {
  return `${label} {${String(content.length)}}\r\n${content.toString('latin1')}`;
}

/** `withUid` puts the UID first, as every UID FETCH answer has it, even when it was also asked for. */
export function parseFetchItems(token: ImapToken | undefined, withUid: boolean): FetchItem[] {
  const items = typeof token === 'string' ? [token] : (token ?? []);
  if (items.length === 0) throw new ImapSyntaxError('Missing fetch items');
  const names = items.map(word);
  const wanted = withUid ? ['UID', ...names.filter((name) => name.toUpperCase() !== 'UID')] : names;
  return wanted.map(parseFetchItem);
}

function parseFetchItem(item: string): FetchItem {
  switch (item.toUpperCase()) {
    case 'UID':
      return { marksSeen: false, render: ({ uid }) => `UID ${String(uid)}` };
    case 'FLAGS':
      return { marksSeen: false, render: ({ seen }) => `FLAGS (${seen ? '\\Seen' : ''})` };
    case 'INTERNALDATE':
      return {
        marksSeen: false,
        render: ({ receivedAt }) => `INTERNALDATE ${quote(formatInternalDate(receivedAt))}`,
      };
    case 'RFC822.SIZE':
      return {
        marksSeen: false,
        render: ({ raw }) => `RFC822.SIZE ${String(Buffer.byteLength(raw))}`,
      };
    case 'RFC822':
      return { marksSeen: true, render: ({ raw }) => literal('RFC822', Buffer.from(raw)) };
    case 'RFC822.HEADER':
      return {
        marksSeen: false,
        render: ({ raw }) => literal('RFC822.HEADER', Buffer.from(splitMessage(raw).header)),
      };
    default:
      return parseBodyItem(item);
  }
}

function parseBodyItem(item: string): FetchItem {
  const match = /^BODY(\.PEEK)?\[([^\]]*)\](?:<(\d+)\.(\d+)>)?$/i.exec(item);
  if (match === null) throw new ImapSyntaxError('Unsupported fetch item');
  const [, peek, section = '', offset, length] = match;
  const select = parseSection(section);
  return {
    marksSeen: peek === undefined,
    render: ({ raw }) => {
      const content = Buffer.from(select(raw));
      if (offset === undefined) return literal(`BODY[${section}]`, content);
      const start = Number(offset);
      return literal(
        `BODY[${section}]<${offset}>`,
        content.subarray(start, start + Number(length)),
      );
    },
  };
}

function parseSection(section: string): (raw: string) => string {
  const fields = /^HEADER\.FIELDS \(([^)]+)\)$/i.exec(section)?.[1];
  if (fields !== undefined) {
    const wanted = fields.toLowerCase().split(' ');
    return (raw) =>
      headerFields(raw)
        .filter(({ name }) => wanted.includes(name))
        .map(({ field }) => `${field}\r\n`)
        .join('') + '\r\n';
  }
  switch (section.toUpperCase()) {
    case '':
      return (raw) => raw;
    case 'HEADER':
      return (raw) => splitMessage(raw).header;
    case 'TEXT':
      return (raw) => splitMessage(raw).text;
    default:
      throw new ImapSyntaxError('Unsupported message section');
  }
}
