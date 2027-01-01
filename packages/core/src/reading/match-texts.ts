import type { RequestRef } from '../ids.js';
import type { ReplyWithoutText } from '../ports/reply-repository.js';
import type { FoundMail } from '../ports/reply-text-reader.js';
import type { AnswersFrom, UpstreamRequest } from '../ports/upstream.js';
import type { ReplyId } from '../replies/reply.js';

export type MailWithText = Extract<FoundMail, { readonly outcome: 'read' }>;

export type MailNamedInText = Extract<FoundMail, { readonly outcome: 'named-in-text' }>;

export interface ToMatch {
  /**
   * The replies that have no text yet. Each is a line in the history of its request. None of a request about
   * which the removal tool doubted a mail (`ReadInLook`) is here.
   */
  readonly waiting: readonly ReplyWithoutText[];
  readonly found: readonly FoundMail[];
  readonly requests: readonly Pick<UpstreamRequest, 'ref' | 'answersFrom'>[];
  /** How many letters of each request came back. */
  readonly cameBack: ReadonlyMap<RequestRef, number>;
  /** Whether `found` has all mails that are left. Otherwise another one may still belong to a request. */
  readonly isAll: boolean;
  /** Replies and mails that the look which asks for the texts has brought itself. */
  readonly newReplies: ReadonlySet<ReplyId>;
  readonly newMails: ReadonlySet<string>;
}

export interface Matched {
  readonly texts: readonly {
    readonly id: ReplyId;
    readonly mail: MailWithText | MailNamedInText;
    /** Nothing but the text names the request, so the rest of it can be about anything (#474). */
    readonly forOwnerOnly: boolean;
  }[];
  /** Mails that nobody has to be asked for again. */
  readonly done: readonly string[];
  /** Mails that are needed again, together with others that were not there this time. */
  readonly tried: readonly string[];
  /** Mails of a company of which there is more than one with the same id, so that one of them is not told. */
  readonly sameId: readonly MailWithText[];
  /** There were more texts than one request gets at once. */
  readonly hadMore: boolean;
}

/** A company that writes more often than this between two looks is not writing answers. */
export const MOST_TEXTS_OF_A_REQUEST = 20;

/**
 * Which text belongs to which reply. Upstream names no mail for a reply. It writes one line for each in the
 * order in which it reads them, and the mails say where they are in that order. So the texts of a request
 * are given only when nothing else is possible: as many mails of the company as replies, and no sign of
 * another mail about the same request. Otherwise none is given, and the person reads the mail in the mailbox.
 *
 * A mail that names the request only in its text has to fit more than that (`onlyInText`).
 */
export function matchTexts(given: ToMatch): Matched {
  const waiting = byRef(given.waiting, ({ ref }) => ref);
  const mails = byRef(given.found, ({ ref }) => ref);
  const senders = new Map(given.requests.map(({ ref, answersFrom }) => [ref, answersFrom]));
  const texts: Matched['texts'][number][] = [];
  const sameId: MailWithText[] = [];
  const neededAgain = new Set<string>();
  let hadMore = false;
  for (const [ref, replies] of waiting) {
    const its = mails.get(ref) ?? [];
    const ofCompany = its
      .filter((mail) => mail.outcome === 'read')
      .filter(({ senderAddress }) => isOfCompany(senderAddress, senders.get(ref)));
    sameId.push(...ofCompany.filter(({ withThisId }) => withThisId > 1));
    const inText = onlyInText(given, replies, its);
    if (inText !== undefined) {
      texts.push(inText);
      continue;
    }
    // Nobody can rely on who wrote these. A letter that came back is usually one of them.
    const notRead = its.filter(({ outcome }) => outcome !== 'read').length;
    const inOrder = sortByPlace(ofCompany);
    const isSure =
      inOrder?.length === replies.length &&
      notRead <= (given.cameBack.get(ref) ?? 0) &&
      ofCompany.every(({ withThisId }) => withThisId === 1);
    if (!isSure) {
      if (!given.isAll) for (const { mailId } of its) neededAgain.add(mailId);
      continue;
    }
    const pairs = replies.flatMap(({ id }, index) => {
      const mail = inOrder[index];
      return mail === undefined ? [] : [{ id, mail, forOwnerOnly: false }];
    });
    hadMore ||= pairs.length > MOST_TEXTS_OF_A_REQUEST;
    texts.push(...pairs.slice(-MOST_TEXTS_OF_A_REQUEST));
  }
  const ids = [...new Set(given.found.map(({ mailId }) => mailId))];
  return {
    texts,
    done: ids.filter((mailId) => !neededAgain.has(mailId)),
    tried: [...neededAgain],
    sameId,
    hadMore,
  };
}

/**
 * The text of a mail that names the request nowhere else. It is given only when one reply waits, this look brought
 * both, all mail was there, and no other mail names the request, whoever wrote that one. It has to come from
 * the company's own domain: a service writes for many companies. If a letter of the request ever came back,
 * nobody can rule out that the mail says so.
 */
function onlyInText(
  { cameBack, isAll, newMails, newReplies, requests }: ToMatch,
  replies: readonly ReplyWithoutText[],
  mails: readonly FoundMail[],
): Matched['texts'][number] | undefined {
  const [reply, ...otherReplies] = replies;
  const [mail, ...otherMails] = mails;
  if (reply === undefined || mail?.outcome !== 'named-in-text') return undefined;
  const from = requests.find(({ ref }) => ref === mail.ref)?.answersFrom;
  const isSure =
    otherReplies.length + otherMails.length === 0 &&
    isAll &&
    newReplies.has(reply.id) &&
    newMails.has(mail.mailId) &&
    mail.withThisId === 1 &&
    (cameBack.get(mail.ref) ?? 0) === 0 &&
    isOfCompany(mail.senderAddress, from) &&
    isBelow(mail.senderAddress, from?.ownDomains ?? []);
  return isSure ? { id: reply.id, mail, forOwnerOnly: true } : undefined;
}

/** Programs that tell that a letter came back write from these, also at the domain of a company. */
const PROGRAMS: ReadonlySet<string> = new Set(['mailer-daemon', 'postmaster']);

/** Anybody can write any sender, and can name any request. Upstream takes this sender for the company's. */
export function isOfCompany(senderAddress: string, from: AnswersFrom | undefined): boolean {
  const at = senderAddress.lastIndexOf('@');
  if (from === undefined || at < 1 || PROGRAMS.has(senderAddress.slice(0, at))) return false;
  return senderAddress === from.address || isBelow(senderAddress, from.domains);
}

/** Whether the address is at one of these domains, or at one below them. */
function isBelow(senderAddress: string, domains: readonly string[]): boolean {
  const domain = senderAddress.slice(senderAddress.lastIndexOf('@') + 1);
  return domains.some((its) => domain === its || domain.endsWith(`.${its}`));
}

/** Undefined when nobody can tell which of several comes first. */
function sortByPlace(mails: readonly MailWithText[]): readonly MailWithText[] | undefined {
  if (mails.length < 2) return mails;
  const placed = mails.flatMap((mail) =>
    mail.place === undefined ? [] : [{ mail, place: mail.place }],
  );
  if (placed.length < mails.length) return undefined;
  return placed
    .sort((a, b) => a.place[0] - b.place[0] || a.place[1] - b.place[1])
    .map(({ mail }) => mail);
}

function byRef<Item>(
  items: readonly Item[],
  refOf: (item: Item) => RequestRef | undefined,
): ReadonlyMap<RequestRef, readonly Item[]> {
  const groups = new Map<RequestRef, Item[]>();
  for (const item of items) {
    const ref = refOf(item);
    if (ref !== undefined) groups.set(ref, [...(groups.get(ref) ?? []), item]);
  }
  return groups;
}
