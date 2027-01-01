import type {
  FoundMail,
  LetterThatWent,
  MailboxLook,
  MailProblem,
  NotReadBecause,
  ReplyContent,
  RequestRef,
  TextOfMail,
} from '@unlisted/core';
import { MAIL_WORDS } from '../gateway/failures.js';
import { isRecord, own, type JsonRecord } from '../state/json.js';
import { oneLine, seen, start } from './seen-text.js';

/** What the program was asked, which its answer names by their place in here. */
export interface Asked {
  readonly mailIds: readonly string[];
  readonly letters: readonly LetterThatWent[];
  /** The folders of the settings, in order. */
  readonly folders: readonly string[];
}

export interface Told {
  /** By the place of the mail in the question. A mail without an entry was not looked at to the end. */
  readonly mails: ReadonlyMap<number, readonly FoundMail[]>;
  readonly look: MailboxLook;
}

/** As much as is kept of a reply (`ReplyKeeper`), and as upstream reads of one. */
const MOST_TEXT = 100_000;
/** The program looks at no more mails with one id in one folder. */
const MOST_WITH_ONE_ID = 1_000;
const FIRST_MAIL = Date.UTC(1990, 0);
const LAST_MAIL = Date.UTC(2100, 0);

/**
 * What `read_replies.py` printed means. The words in it come from strangers, and the program took their
 * mail apart, so this trusts nothing of it: a line that is not as it should be counts for nothing, and
 * each text is cut and cleaned again. No error quotes it.
 */
export function toldBy(output: string, asked: Asked): Told {
  const mails = new Map<number, FoundMail[]>();
  let look: MailboxLook | undefined;
  for (const line of output.split('\n')) {
    const said = parse(line);
    if (said === undefined) continue;
    look ??= readEnd(said, asked);
    const found = readMail(said, asked);
    if (found === undefined) continue;
    const others = mails.get(found.place) ?? [];
    mails.set(found.place, [...others, found.mail]);
  }
  return { mails, look: look ?? { foldersNotFound: [], stopped: NOT_UNDERSTOOD } };
}

export type Stopped = NonNullable<MailboxLook['stopped']>;

const stop = (problem: MailProblem, reason: string, code?: string | number): Stopped => ({
  problem,
  reason,
  ...(code === undefined ? {} : { code }),
});

export const TOO_SLOW = stop('server-unreachable', 'the mail server takes too long to answer');
/** The program ended without an answer: with this exit code or signal, if that is known. */
export const withoutAnswer = (how?: string | number): Stopped =>
  stop('mailbox-not-read', 'the reading of replies ended without an answer', how);
/** The program was not started, for this reason in the words of `MailServerCheck`. */
export const notUsable = (reason: string): Stopped => stop('server-not-usable', reason);
const NOT_UNDERSTOOD = stop(
  'mailbox-not-read',
  'the reading of replies gave an answer that the app cannot read',
);

function parse(line: string): JsonRecord | undefined {
  try {
    const said: unknown = JSON.parse(line);
    return isRecord(said) ? said : undefined;
  } catch {
    return undefined;
  }
}

function readEnd(said: JsonRecord, { folders, mailIds }: Asked): MailboxLook | undefined {
  const [missing, failure] = [own(said, 'missing'), own(said, 'failure')];
  if (!Array.isArray(missing) || failure === undefined) return undefined;
  const foldersNotFound = folders.filter((_, place) => missing.includes(place));
  if (failure === null) return { foldersNotFound };
  const places = own(said, 'at');
  const ids = Array.isArray(places) ? places.flatMap((place) => at(mailIds, place) ?? []) : [];
  const stopped = isRecord(failure) ? readFailure(failure) : NOT_UNDERSTOOD;
  return { foldersNotFound, stopped: { ...stopped, ...(ids.length === 0 ? {} : { at: ids }) } };
}

function readFailure(failure: JsonRecord): Stopped {
  const number = own(failure, 'number');
  const code = typeof number === 'number' ? number : undefined;
  switch (own(failure, 'kind')) {
    case 'certificate':
      return stop('bad-certificate', MAIL_WORDS.certificate);
    case 'login':
      return stop('wrong-password', MAIL_WORDS.login);
    case 'not-now':
      return stop('server-unreachable', MAIL_WORDS.loginForNow);
    case 'not-offered':
      return stop('server-unreachable', MAIL_WORDS.notOffered);
    case 'no-connection':
      return stop('server-unreachable', MAIL_WORDS.noConnection, code);
    case 'lost':
      return stop('server-unreachable', MAIL_WORDS.lost, code);
    case 'slow':
      return TOO_SLOW;
    case 'too-much':
      return stop('mailbox-not-read', 'the mail server says far more than it was asked');
    case 'full':
      return stop('mailbox-not-read', 'the replies are longer than what is read at once');
    case 'other': {
      const error = own(failure, 'error');
      const isName = typeof error === 'string' && /^[a-z]{1,40}$/i.test(error);
      return stop('mailbox-not-read', 'the reading of replies failed', isName ? error : undefined);
    }
    default:
      return NOT_UNDERSTOOD;
  }
}

/** What the program says when there is no text, and in the words of the app. */
const REASONS: ReadonlyMap<unknown, NotReadBecause> = new Map([
  ['something-else', 'names-no-request'],
  ['only-in-text', 'only-in-text'],
  ['not-found', 'not-found'],
  ['too-large', 'too-large'],
  ['unreadable', 'unreadable'],
  ['refused', 'refused'],
  ['not-reached', 'not-reached'],
]);

function readMail(
  said: JsonRecord,
  { mailIds, letters }: Asked,
): { readonly place: number; readonly mail: FoundMail } | undefined {
  const [place, different, is] = [own(said, 'mail'), own(said, 'different'), own(said, 'is')];
  const mailId = at(mailIds, place);
  if (mailId === undefined || typeof place !== 'number' || typeof different !== 'number') {
    return undefined;
  }
  const withThisId = Math.max(0, Math.min(MOST_WITH_ONE_ID, Math.trunc(different)));
  const ref = at(letters, own(said, 'request'))?.ref;
  const about = { mailId, withThisId };
  const text = is === 'read' || is === 'only-in-text' ? readText(said, ref) : undefined;
  if (text !== undefined) {
    return {
      place,
      mail: { ...about, outcome: is === 'read' ? 'read' : 'named-in-text', ...text },
    };
  }
  const because = REASONS.get(is);
  if (because === undefined) return undefined;
  const names = ref === undefined || because === 'names-no-request' ? {} : { ref };
  return { place, mail: { ...about, outcome: 'not-read', because, ...names } };
}

/** The text and what goes with it, or undefined when any of that is not as it should be. */
function readText(said: JsonRecord, ref: RequestRef | undefined): TextOfMail | undefined {
  const content = readContent(said);
  const senderAddress = own(said, 'address');
  if (ref === undefined || content === undefined || typeof senderAddress !== 'string') {
    return undefined;
  }
  return {
    ref,
    receivedAt: readTime(own(said, 'arrived')),
    ...readPlace(own(said, 'at')),
    senderAddress: oneLine(senderAddress),
    content,
  };
}

function at<T>(list: readonly T[], place: unknown): T | undefined {
  return typeof place === 'number' ? list[place] : undefined;
}

/** Left out when the program says none that can be. */
function readPlace(at: unknown): { readonly place?: readonly [folder: number, number: number] } {
  if (!Array.isArray(at) || at.length !== 2) return {};
  const [folder, number] = at as readonly unknown[];
  return isWhole(folder) && isWhole(number) ? { place: [folder, number] } : {};
}
const isWhole = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

function readTime(seconds: unknown): Date | undefined {
  if (typeof seconds !== 'number') return undefined;
  const time = seconds * 1000;
  return time >= FIRST_MAIL && time <= LAST_MAIL ? new Date(time) : undefined;
}

function readContent(said: JsonRecord): ReplyContent | undefined {
  const [sender, subject, text] = [own(said, 'from'), own(said, 'subject'), own(said, 'text')];
  const [isCut, hasAttachments] = [own(said, 'cut'), own(said, 'attachments')];
  if (typeof sender !== 'string' || typeof subject !== 'string' || typeof text !== 'string') {
    return undefined;
  }
  if (typeof isCut !== 'boolean' || typeof hasAttachments !== 'boolean') return undefined;
  const all = seen(text);
  return {
    sender: oneLine(sender),
    subject: oneLine(subject),
    text: start(all, MOST_TEXT),
    isCut: isCut || all.length > MOST_TEXT,
    hasAttachments,
  };
}
