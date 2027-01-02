import type { RequestRef } from '../ids.js';
import type { SaidMeaning } from './meaning.js';

declare const brand: unique symbol;
/** The app's own id of a stored reply. It is random and says nothing about the mail. */
export type ReplyId = string & { readonly [brand]: 'ReplyId' };
export const asReplyId = (value: string): ReplyId => value as ReplyId;

/**
 * What the company wrote, and never an attachment. A stranger decided what is in it: show it as plain
 * text, follow no link in it, and never put it into a log or an error.
 */
export interface ReplyContent {
  /** As the mail names it. Anybody can write anything here. */
  readonly sender: string;
  readonly subject: string;
  readonly text: string;
  /** Only the start of the text is here. The whole mail is in the mailbox. */
  readonly isCut: boolean;
  /** The mail had an attachment. It is only in the mailbox. */
  readonly hasAttachments: boolean;
}

/**
 * How the text of replies gets into the app: it fetches them from the mailbox, or the person pastes what they
 * want to keep, or there are none. That a company answered, and what kind of answer it is, is stored either way.
 */
export const REPLY_TEXTS = ['read-by-the-app', 'pasted', 'nothing'] as const;
export type ReplyTexts = (typeof REPLY_TEXTS)[number];

export type ReplyOrigin = 'mailbox' | 'pasted';

/** Why there is no content. The mail may still be in the mailbox. */
export type NoContentBecause =
  /** The text was not fetched yet. The same look does it, or the next one. */
  | 'not-yet'
  /** The mail could not be read again after upstream had read it, or nobody can tell which one it was. */
  | 'not-fetched'
  /** The person wants no text of replies to be kept. */
  | 'switched-off'
  /** It was deleted after the time for which text is kept. */
  | 'too-old';

/** That a company answered. This stays for as long as the person does, also without the content. */
export interface ReplySummary {
  readonly id: ReplyId;
  readonly ref: RequestRef;
  /** When the mail came. For a mail without a date that can be right, when the app looked. */
  readonly receivedAt: Date;
  /** What upstream took it to mean, in its own word. It can be wrong, and it can be a new word. */
  readonly kind: string;
  /** When somebody first said that it is read. Undefined until then. */
  readonly readAt: Date | undefined;
  readonly origin: ReplyOrigin;
  /** What it says can be about anything, so nobody gets the content but the owner of the person (#474). */
  readonly forOwnerOnly: boolean;
  /** What somebody said that it means (#523). Left out when nobody did. */
  readonly said?: SaidMeaning | 'damaged';
  readonly content: 'kept' | NoContentBecause;
}

export interface Reply extends Omit<ReplySummary, 'content'> {
  readonly content: ReplyContent | NoContentBecause;
}

/** In place of a content that only the owner of the person gets. */
export type ForOwnerOnly = 'for-owner-only';

/** As whoever asked may see it (`Replies`). */
export interface ShownSummary extends Omit<ReplySummary, 'content'> {
  readonly content: ReplySummary['content'] | ForOwnerOnly;
  /** One that was pasted and one from the mailbox say the same. Only in a list, and only for these two. */
  readonly mayBeTwice?: true;
}
export interface ShownReply extends Omit<Reply, 'content'> {
  readonly content: Reply['content'] | ForOwnerOnly;
}

/** What upstream acts on, or what needs nothing. A person has to read any other reply. */
const UNDERSTOOD: ReadonlySet<string> = new Set([
  'bounced',
  'done',
  'moved',
  'no_record',
  'received',
  'refused',
  'suppressed',
  'use_form',
  'wants_details',
  'wants_id',
]);

/** The company wants a link opened. Upstream opens none, and nor does the app. */
const WANTS_LINK = 'click_link';

/** What a reply of this kind needs from the person, by what upstream took it to mean. */
export const whatReplyNeeds = (kind: string): 'nothing' | 'link' | 'reading' =>
  kind === WANTS_LINK ? 'link' : UNDERSTOOD.has(kind) ? 'nothing' : 'reading';

/**
 * Whether the app cannot tell what the reply asks for: it is `unclear`, wants a link opened, or is of a kind
 * that a later upstream version brought. It stays so when somebody has read it.
 */
export const isNotClear = ({ kind }: Pick<ReplySummary, 'kind'>): boolean =>
  whatReplyNeeds(kind) !== 'nothing';

/** Whether the reply waits for somebody to read it, because it is not clear. */
export const waitsToBeRead = ({ kind, readAt }: Pick<ReplySummary, 'kind' | 'readAt'>): boolean =>
  readAt === undefined && isNotClear({ kind });
