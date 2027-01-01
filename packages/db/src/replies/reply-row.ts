import { createHash } from 'node:crypto';
import { REPLY_TEXTS, UnreadableReplyError, asReplyId, asRequestRef } from '@unlisted/core';
import type {
  ContentAge,
  FetchedTexts,
  NewReply,
  NoContentBecause,
  PersonId,
  Reply,
  ReplyContent,
  ReplyList,
  ReplyOrigin,
  ReplySummary,
  ReplyTexts,
  SeenMail,
} from '@unlisted/core';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type ReplyRow = typeof schema.reply.$inferSelect;

/** Whatever is in the columns that a list reads. Times are dates, and flags are booleans. */
export type SummaryValues = Readonly<
  Record<
    | 'id'
    | 'requestRef'
    | 'receivedAt'
    | 'class'
    | 'readAt'
    | 'noContentBecause'
    | 'hasAll'
    | 'origin'
    | 'forOwnerOnly',
    unknown
  >
>;
export type ReplyValues = SummaryValues &
  Readonly<Record<'sender' | 'subject' | 'text' | 'isCut' | 'hasAttachments', unknown>>;

const REASONS: Readonly<Record<NoContentBecause, true>> = {
  'not-yet': true,
  'not-fetched': true,
  'switched-off': true,
  'too-old': true,
};

/** Thrown for a value that the app cannot have written. It never leaves this file. */
class DamagedValue extends Error {
  constructor(readonly place: string) {
    super('damaged value');
  }
}

/** The value, if the app can have written it to that column. */
function check<Value>(
  isValue: (value: unknown) => value is Value,
  value: unknown,
  column: string,
): Value {
  if (!isValue(value)) throw new DamagedValue(`reply.${column}`);
  return value;
}
const isText = (value: unknown): value is string => typeof value === 'string';
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
/** Postgres has a time that never comes, and one before all others. */
export const isTime = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
/** Both databases take any text here. */
const isReason = (value: unknown): value is NoContentBecause =>
  isText(value) && Object.hasOwn(REASONS, value);

const isOrigin = (value: unknown): value is ReplyOrigin =>
  value === 'mailbox' || value === 'pasted';

function toSummary(row: SummaryValues): ReplySummary {
  const { readAt, noContentBecause, hasAll } = row;
  // A reply that lacks its text and does not say why, or the other way round.
  if (hasAll !== (noContentBecause === null)) throw new DamagedValue('reply.no_content_because');
  return {
    id: asReplyId(check(isText, row.id, 'id')),
    ref: asRequestRef(check(isText, row.requestRef, 'request_ref')),
    receivedAt: check(isTime, row.receivedAt, 'received_at'),
    kind: check(isText, row.class, 'class'),
    readAt: readAt === null ? undefined : check(isTime, readAt, 'read_at'),
    origin: check(isOrigin, row.origin, 'origin'),
    forOwnerOnly: check(isFlag, row.forOwnerOnly, 'for_owner_only'),
    content:
      noContentBecause === null ? 'kept' : check(isReason, noContentBecause, 'no_content_because'),
  };
}

export function toList(rows: readonly SummaryValues[]): ReplyList {
  const replies: ReplySummary[] = [];
  const damaged: ReplyList['damaged'][number][] = [];
  for (const row of rows) {
    try {
      replies.push(toSummary(row));
    } catch (error) {
      if (!(error instanceof DamagedValue)) throw error;
      const { id, requestRef } = row;
      damaged.push({
        id: isText(id) ? asReplyId(id) : undefined,
        ref: isText(requestRef) ? asRequestRef(requestRef) : undefined,
        place: error.place,
        ...(isTime(row.readAt) ? { isRead: true } : {}),
      });
    }
  }
  return { replies, damaged };
}

export function toReply(personId: PersonId, row: ReplyValues): Reply {
  try {
    const { content, ...summary } = toSummary(row);
    if (content !== 'kept') return { ...summary, content };
    return {
      ...summary,
      content: {
        sender: check(isText, row.sender, 'sender'),
        subject: check(isText, row.subject, 'subject'),
        text: check(isText, row.text, 'text'),
        isCut: check(isFlag, row.isCut, 'is_cut'),
        hasAttachments: check(isFlag, row.hasAttachments, 'has_attachments'),
      },
    };
  } catch (error) {
    throw error instanceof DamagedValue ? new UnreadableReplyError(personId, error.place) : error;
  }
}

/** What the person chose, from whatever is stored there. Undefined when that is damaged. */
export const chosenIn = (value: unknown): ReplyTexts | undefined =>
  REPLY_TEXTS.find((each) => each === value);

export function toReplyTexts(personId: PersonId, value: unknown): ReplyTexts {
  const chosen = chosenIn(value);
  if (chosen === undefined) throw new UnreadableReplyError(personId, 'person.reply_texts');
  return chosen;
}

export const toAge = (row: Readonly<Record<'storedAt' | 'oldNotedAt', unknown>>): ContentAge => ({
  storedAt: isTime(row.storedAt) ? row.storedAt : undefined,
  notedAt: isTime(row.oldNotedAt) ? row.oldNotedAt : undefined,
});

/**
 * What stands for a mail in `seen_mail`. An id can be of any length, and in a JavaScript text it can have
 * halves of characters, which would all be the same one in UTF-8.
 *
 * **Changing what comes out of this makes every mail new:** each reply would be stored once more, also
 * those whose content was deleted.
 */
export const markOf = (mailId: string): string =>
  createHash('sha256').update(mailId, 'utf16le').digest('base64url');

/** The marks of these mails, each once. */
export const marksOf = (mails: readonly SeenMail[]): readonly string[] => [
  ...new Set(mails.flatMap(({ mailId }) => (mailId === undefined ? [] : [markOf(mailId)]))),
];

/** Every column that has to do with the content, so that nothing stays of what was there before. */
export const contentColumns = (
  content: ReplyContent | NoContentBecause,
): Pick<
  ReplyRow,
  'noContentBecause' | 'oldNotedAt' | 'isCut' | 'hasAttachments' | 'sender' | 'subject' | 'text'
> => {
  if (typeof content !== 'string') {
    const { sender, subject, text, isCut, hasAttachments } = content;
    const its = { sender, subject, text, isCut, hasAttachments };
    return { ...its, noContentBecause: null, oldNotedAt: null };
  }
  const nothing = { sender: null, subject: null, text: null, isCut: false, hasAttachments: false };
  return { ...nothing, noContentBecause: content, oldNotedAt: null };
};

/** Far more replies than anybody gets. A number above it is damaged, and Postgres takes no larger one. */
export const HIGHEST_NUMBER = 2_000_000_000;

/**
 * What tells a mail from another one with the same id. Its date is not in it: the same mail can have two
 * when it is in two folders.
 */
function whatItSays({ mailId, reply }: SeenMail): string {
  const { ref, kind, content } = reply ?? {};
  const { sender, subject, text, isCut, hasAttachments } =
    typeof content === 'object' ? content : {};
  const all = [mailId, ref, kind, sender, subject, text, isCut, hasAttachments];
  return createHash('sha256').update(JSON.stringify(all)).digest('base64url');
}

/**
 * The rows for the replies in the mails that are new. `newMarks` are the marks of those, `last` is the
 * highest number so far, and `chosen` is whatever is stored about the texts. That a company answered is
 * stored whatever is there. Content needs a choice that can be read.
 */
export function replyRows(
  personId: PersonId,
  mails: readonly SeenMail[],
  newMarks: Iterable<string>,
  last: number,
  chosen: unknown,
): ReplyRow[] {
  const isNew = new Set(newMarks);
  const said = new Set<string>();
  return mails
    .filter((mail) => {
      if (mail.mailId === undefined) return true;
      const what = whatItSays(mail);
      if (said.has(what) || !isNew.has(markOf(mail.mailId))) return false;
      said.add(what);
      return true;
    })
    .flatMap(({ reply }) => (reply === undefined ? [] : [reply]))
    .map(({ id, ref, receivedAt, storedAt, kind, content, line }, index) => ({
      id,
      personId,
      requestRef: ref,
      number: Math.min(Math.max(last, 0) + index + 1, HIGHEST_NUMBER),
      receivedAt,
      storedAt,
      class: kind,
      readAt: null,
      ...contentColumns(contentToKeep(personId, content, chosen)),
      historyLine: line?.place ?? null,
      lineHash: line === undefined ? null : hashOfLine(line.text),
      origin: 'mailbox',
      forOwnerOnly: false,
    }));
}

const hashOfLine = (text: string): string =>
  createHash('sha256').update(text, 'utf16le').digest('base64url');

function contentToKeep(
  personId: PersonId,
  content: NewReply['content'],
  chosen: unknown,
): ReplyContent | NoContentBecause {
  const isText = typeof content === 'object';
  const texts = isText ? toReplyTexts(personId, chosen) : chosenIn(chosen);
  if (texts === 'nothing') return 'switched-off';
  if (texts === 'pasted') return 'not-fetched';
  // Also while the choice is damaged. Then no text is fetched until somebody has chosen again.
  return content === 'later' ? 'not-yet' : (content ?? 'not-fetched');
}

/** What `addTexts` has to save, by what the person wants at this moment. */
export function whatToSave(
  personId: PersonId,
  chosen: unknown,
  { all, done, texts, tried }: FetchedTexts,
): {
  readonly texts: FetchedTexts['texts'];
  /** Marks of mails. */
  readonly done: readonly string[];
  readonly tried: readonly string[];
  /** Why a reply that goes on without its text has none, once no mail is left. */
  readonly otherwise: NoContentBecause;
} {
  const choice = toReplyTexts(personId, chosen);
  const marks = (mailIds: readonly string[]): string[] => [...new Set(mailIds.map(markOf))];
  if (choice !== 'read-by-the-app') {
    const otherwise = choice === 'nothing' ? 'switched-off' : 'not-fetched';
    return { texts: [], done: marks(all), tried: [], otherwise };
  }
  const isDone = new Set(done);
  return {
    texts,
    done: marks(done),
    tried: marks(tried.filter((mailId) => !isDone.has(mailId))),
    otherwise: 'not-fetched',
  };
}

/** A mail that was asked for once. It is done after `MOST_TRIES`. */
export const firstTry = { tries: 1, isDone: false };

/** Those that are not done, with the ones that nobody has asked for yet in front. */
export function toAskFor(
  mailIds: readonly string[],
  rows: readonly { readonly mail: unknown; readonly isDone: unknown; readonly tries: unknown }[],
): readonly string[] {
  const known = new Map(rows.map((row) => [row.mail, row]));
  const left = mailIds.flatMap((mailId) => {
    const row = known.get(markOf(mailId));
    // What is damaged counts as done: asking for it again could tell a reply twice.
    if (row !== undefined && row.isDone !== false) return [];
    return [{ mailId, tries: typeof row?.tries === 'number' ? row.tries : 0 }];
  });
  return left.sort((a, b) => a.tries - b.tries).map(({ mailId }) => mailId);
}
