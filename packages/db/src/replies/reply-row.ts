import { createHash } from 'node:crypto';
import {
  KEPT_FOR_PLACE,
  REPLY_TEXTS,
  UnreadableReplyError,
  asPersonId,
  asReplyId,
  asRequestRef,
  isKeptFor,
  lookAt,
  retentionStep,
} from '@unlisted/core';
import type {
  ContentAge,
  FetchedTexts,
  KeptFor,
  NewReply,
  NoContentBecause,
  PasteResult,
  PersonId,
  ReadInLook,
  Reply,
  ReplyContent,
  ReplyList,
  ReplyOrigin,
  ReplySummary,
  ReplyTexts,
  RequestRef,
  SeenMail,
} from '@unlisted/core';
import type * as schema from '../schema/sqlite.js';
import { NOTHING_SAID, saidIn, type MeaningValues } from './meaning-row.js';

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
> &
  MeaningValues;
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

function toSummary(personId: PersonId, row: SummaryValues): ReplySummary {
  const { readAt, noContentBecause, hasAll } = row;
  // A reply that lacks its text and does not say why, or the other way round.
  if (hasAll !== (noContentBecause === null)) throw new DamagedValue('reply.no_content_because');
  const said = saidIn(personId, row);
  return {
    id: asReplyId(check(isText, row.id, 'id')),
    ref: asRequestRef(check(isText, row.requestRef, 'request_ref')),
    receivedAt: check(isTime, row.receivedAt, 'received_at'),
    kind: check(isText, row.class, 'class'),
    readAt: readAt === null ? undefined : check(isTime, readAt, 'read_at'),
    origin: check(isOrigin, row.origin, 'origin'),
    forOwnerOnly: check(isFlag, row.forOwnerOnly, 'for_owner_only'),
    ...(said === undefined ? {} : { said }),
    content:
      noContentBecause === null ? 'kept' : check(isReason, noContentBecause, 'no_content_because'),
  };
}

export function toList(personId: PersonId, rows: readonly SummaryValues[]): ReplyList {
  const replies: ReplySummary[] = [];
  const damaged: ReplyList['damaged'][number][] = [];
  for (const row of rows) {
    try {
      replies.push(toSummary(personId, row));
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
    const { content, ...summary } = toSummary(personId, row);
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

/** How long the person wants their texts to be kept. Undefined when what is stored is damaged. */
export const keptForIn = (value: unknown): KeptFor | undefined =>
  value === null
    ? 'until-deleted'
    : typeof value === 'number' && isKeptFor(value)
      ? value
      : undefined;

export function toKeptFor(personId: PersonId, value: unknown): KeptFor {
  const keptFor = keptForIn(value);
  if (keptFor === undefined) throw new UnreadableReplyError(personId, KEPT_FOR_PLACE);
  return keptFor;
}

export const keptForColumn = (keptFor: KeptFor): number | null =>
  keptFor === 'until-deleted' ? null : keptFor;

/** The people of whom nobody can tell what they chose. */
export const damagedIn = (
  people: readonly { readonly id: string; readonly keptFor: unknown }[],
): readonly PersonId[] =>
  people.flatMap(({ id, keptFor }) => (keptForIn(keptFor) === undefined ? [asPersonId(id)] : []));

/** What a look does with a text. If nobody can tell how long it is to be kept, it stays. */
export const stepFor = (
  row: Parameters<typeof toAge>[0] & { readonly keptFor: unknown },
  now: Date,
): ReturnType<typeof retentionStep> =>
  retentionStep(toAge(row), lookAt(now, keptForIn(row.keptFor) ?? 'until-deleted'));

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

const DOUBT = 'doubted:';
/** Finds all marks that `doubtOf` gives. */
export const ANY_DOUBT = `${DOUBT}%`;
/**
 * Stands in `seen_mail` for a mail about this request that the removal tool doubted, and that is not known by
 * its id. It can be no mark of a mail, because those have no colon.
 */
export const doubtOf = (ref: string): string => `${DOUBT}${markOf(ref)}`;

/** A mail, or a doubt, that is not done and that nobody has asked for yet. */
export const notDone = { tries: 0, isDone: false };

/** What `ReadInLook` leaves in `seen_mail`. */
export const marksToKeep = (read: ReadInLook | undefined): readonly string[] => [
  ...new Set([...(read?.toFetch ?? []).map(markOf), ...(read?.doubted ?? []).map(doubtOf)]),
];

/** The rows of `request_doubt`. */
export const doubtRows = (
  personId: PersonId,
  read: ReadInLook | undefined,
): readonly (typeof schema.requestDoubt.$inferInsert)[] =>
  [...new Set(read?.doubted)].map((requestRef) => ({
    ...{ personId, requestRef, since: read?.at ?? new Date(0) },
  }));

export const toDoubts = (
  rows: readonly { readonly requestRef: string; readonly since: unknown }[],
): ReadonlyMap<RequestRef, Date> =>
  new Map(
    rows.map(({ requestRef, since }) => {
      const time = typeof since === 'number' ? new Date(since) : since;
      return [asRequestRef(requestRef), isTime(time) ? time : new Date(0)];
    }),
  );

/** Those of the replies that wait for a text and cannot get one. `marks` has all doubts that are there. */
export const withDoubt = <Row extends { readonly ref: string }>(
  waiting: readonly Row[],
  marks: readonly { readonly mail: unknown }[],
): readonly Row[] => {
  const doubts = new Set(marks.map(({ mail }) => mail));
  return waiting.filter(({ ref }) => doubts.has(doubtOf(ref)));
};

/** Why a reply that goes on without its text has none. */
export const withoutText = (chosen: unknown): NoContentBecause =>
  chosenIn(chosen) === 'nothing' ? 'switched-off' : 'not-fetched';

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
    .map(({ id, ref, receivedAt, storedAt, kind, content, line, origin }, index) => ({
      id,
      personId,
      requestRef: ref,
      number: Math.min(Math.max(last, 0) + index + 1, HIGHEST_NUMBER),
      receivedAt,
      storedAt,
      class: kind,
      readAt: null,
      ...contentColumns(contentToKeep(personId, content, chosen, origin)),
      historyLine: line?.place ?? null,
      lineHash: line === undefined ? null : hashOfLine(line.text),
      origin: origin ?? 'mailbox',
      forOwnerOnly: false,
      ...NOTHING_SAID,
    }));
}

const hashOfLine = (text: string): string =>
  createHash('sha256').update(text, 'utf16le').digest('base64url');

function contentToKeep(
  personId: PersonId,
  content: NewReply['content'],
  chosen: unknown,
  origin: NewReply['origin'],
): ReplyContent | NoContentBecause {
  const isText = typeof content === 'object';
  const texts = isText ? toReplyTexts(personId, chosen) : chosenIn(chosen);
  if (texts === 'nothing') return 'switched-off';
  if (texts === 'pasted' && origin !== 'pasted') return 'not-fetched';
  // Also while the choice is damaged. Then no text is fetched until somebody has chosen again.
  return content === 'later' ? 'not-yet' : (content ?? 'not-fetched');
}

/** What `pasteText` may do, by what is there. Without `columns` it changes nothing. */
export function whatToPaste(
  personId: PersonId,
  chosen: unknown,
  row: { readonly origin: unknown; readonly hasText: unknown; readonly text: unknown } | undefined,
  content: ReplyContent,
  storedAt: Date,
  /** What whoever pasted it had seen. */
  before: string | undefined,
): { readonly result: PasteResult; readonly columns?: Partial<ReplyRow> } {
  if (row === undefined) return { result: 'no-such-reply' };
  if (toReplyTexts(personId, chosen) === 'nothing') return { result: 'switched-off' };
  // SQLite has a number for a flag. An origin that is damaged says nothing about who wrote the text.
  const hasText = row.hasText === true || row.hasText === 1;
  if (hasText && row.origin !== 'pasted') return { result: 'has-text' };
  // One that is damaged can be shown to nobody, so it may be replaced.
  if (isText(row.text) && row.text !== before && row.text !== content.text) {
    return { result: 'changed' };
  }
  const columns = { ...contentColumns(content), origin: 'pasted', storedAt } as const;
  return { result: 'saved', columns };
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
    return { texts: [], done: marks(all), tried: [], otherwise: withoutText(choice) };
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
