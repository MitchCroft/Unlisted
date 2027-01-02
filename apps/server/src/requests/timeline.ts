import {
  waitsToBeRead,
  type CountedAsSent,
  type KeptLetter,
  type KnownRequest,
  type ReplyLine,
  type SaidAnswer,
  type SaidMeaning,
  type ShownSummary,
  type TimelineEntry,
} from '@unlisted/core';
import type { HistoryLine } from '@unlisted/upstream-adapter';
import type { WhoSaid } from '../audit/shown-accounts.js';

export interface Happened {
  readonly request: KnownRequest;
  /** Oldest first. */
  readonly sent: readonly (KeptLetter | 'unreadable')[];
  /** Oldest first. */
  readonly replies: readonly ShownSummary[];
  /** The lines of the request's log. */
  readonly history: readonly HistoryLine[];
  readonly counted?: CountedAsSent;
  /** When the person set the reminder aside, if none goes because of that. */
  readonly reminderLeftOut?: { readonly since: Date | undefined } | undefined;
  readonly who: WhoSaid;
}

/**
 * All that is known of one request, the oldest first. The history names only days, and some letters have
 * no time at all: each of those stays behind what came before it in its own list.
 */
export function timelineOf(happened: Happened): TimelineEntry[] {
  const { request, replies, history, who } = happened;
  const said = new Set([...linesForOwnWords(history), ...linesOfMoreReminders(history)]);
  const shown = history.filter((line) => !said.has(line));
  const alsoStored = linesOfReplies(shown, replies);
  const entries = [
    ...inOrder([
      ...shown
        .filter((line) => !alsoStored.has(line))
        .map(({ day, text }) => ({ kind: 'note', at: timeOf(day), text }) as const),
    ]),
    ...inOrder(lettersOf(happened)),
    ...inOrder(formsOf(happened)),
    ...inOrder(leftOutOf(happened)),
    ...inOrder(notSentOf(happened)),
    ...inOrder(
      replies.map((reply) => {
        const line = replyLine(reply, request.brokerName, who);
        return { kind: 'reply', at: line.receivedAt, reply: line } as const;
      }),
    ),
  ];
  // Sorting keeps the order of what is at the same time.
  return entries.sort((a, b) => a.from - b.from).map(({ entry }) => entry);
}

/** That a reply is there, and nothing of what it says. */
export const replyLine = (reply: ShownSummary, company: string, who: WhoSaid): ReplyLine => ({
  id: reply.id,
  ref: reply.ref,
  company,
  receivedAt: reply.receivedAt.toISOString(),
  kind: reply.kind,
  isRead: reply.readAt !== undefined,
  waitsToBeRead: waitsToBeRead(reply),
  text: reply.origin === 'pasted' && reply.content === 'kept' ? 'pasted' : reply.content,
  ...(reply.mayBeTwice === true ? { mayBeTwice: true } : {}),
  // When that is damaged, nobody has said anything that can be shown, and somebody can say it again.
  ...(typeof reply.said === 'object' ? { said: saidAnswer(reply.said, who) } : {}),
});

export const saidAnswer = <Said extends SaidMeaning>(
  { at, by, meaning }: Said,
  who: WhoSaid,
): SaidAnswer<Said['meaning']> => ({ meaning, by: who(by), at: at?.toISOString() });

interface Placed {
  readonly entry: TimelineEntry;
  readonly from: number;
}

function inOrder(entries: readonly TimelineEntry[]): Placed[] {
  let before = Number.NEGATIVE_INFINITY;
  return entries.map((entry) => {
    if (entry.at !== undefined) before = Date.parse(entry.at);
    return { entry, from: before };
  });
}

/** An hour that is on this day from Hawaii to New Zealand, because the page shows its own time. */
function timeOf(day: string | undefined): string | undefined {
  const time = new Date(`${day ?? ''}T10:00:00.000Z`);
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString();
}

/** Letters from before the app noted times get what upstream says about them. */
function lettersOf({ counted, request, sent }: Happened): TimelineEntry[] {
  const letters = sent.filter((letter) => letter !== 'unreadable');
  const isFirst = ({ kind }: KeptLetter): boolean => kind === 'first-letter';
  const first = letters.find(isFirst);
  const wentAgain = letters.findLast(isFirst) !== first;
  return letters.map((letter) => {
    const { ref, followUp, kind, text, to, subject, sentAt } = letter;
    const isCounted = counted?.letters.has(letter) === true;
    const at =
      sentAt ??
      (letter === first && !(isCounted && wentAgain) ? request.sentAt : undefined) ??
      (kind === 'reminder' && request.reminder === 'sent' ? request.remindedAt : undefined);
    return {
      kind: 'letter',
      at: at?.toISOString(),
      letter: {
        ref,
        ...(followUp === undefined ? {} : { followUp }),
        ...{ kind, text, to, subject },
        ...(isCounted ? { countedAsSent: true } : {}),
      },
    };
  });
}

function leftOutOf({ reminderLeftOut }: Happened): TimelineEntry[] {
  if (reminderLeftOut === undefined) return [];
  return [{ kind: 'reminder-left-out', at: reminderLeftOut.since?.toISOString() }];
}

function notSentOf({ request: { notSent } }: Happened): TimelineEntry[] {
  if (notSent === undefined) return [];
  return [{ kind: 'letter-not-sent', at: notSent.at.toISOString(), to: notSent.letter?.to }];
}

/** Upstream keeps only the text of the newest form. */
function formsOf({ request, sent, history }: Happened): TimelineEntry[] {
  const forms = history.filter(({ isForm }) => isForm);
  return forms.map(({ day }, index) => ({
    kind: 'form',
    at:
      index === 0 && sent.length === 0
        ? (request.sentAt?.toISOString() ?? timeOf(day))
        : timeOf(day),
    text: index === forms.length - 1 ? request.formText : undefined,
  }));
}

/**
 * When the person says that a form demands an ID, upstream writes that down and can note a reply for it right
 * after. No company wrote that one. If it was a company after all, its stored reply is shown by itself.
 */
function linesForOwnWords(history: readonly HistoryLine[]): ReadonlySet<HistoryLine> {
  const lines = new Set<HistoryLine>();
  let demand: HistoryLine | undefined;
  for (const line of history) {
    if (line.isIdDemandOfForm) demand = line;
    else if (line.replyKind !== undefined) {
      if (demand?.day === line.day && demand !== undefined) lines.add(line);
      demand = undefined;
    }
  }
  return lines;
}

/**
 * Upstream writes a reminder again and again when nobody wants it, and the app takes each one out at once. That
 * is two lines each time, and the first two say it all.
 */
function linesOfMoreReminders(history: readonly HistoryLine[]): readonly HistoryLine[] {
  const pairs: (readonly [HistoryLine, HistoryLine])[] = [];
  let written: HistoryLine | undefined;
  for (const line of history) {
    if (line.reminder === 'written') written = line;
    else if (line.reminder === 'set-aside' && written !== undefined) {
      pairs.push([written, line]);
      written = undefined;
    }
  }
  return pairs.slice(1).flat();
}

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/**
 * The lines that say no more than a stored reply does. Upstream writes one when it reads a reply, on that
 * day or later, and by the clock of the server, which can be on another day than the time of the mail.
 */
function linesOfReplies(
  history: readonly HistoryLine[],
  replies: readonly ShownSummary[],
): ReadonlySet<HistoryLine> {
  const left = [...replies];
  return new Set(
    history.filter(({ day, replyKind }) => {
      if (replyKind === undefined) return false;
      const until = Date.parse(`${day ?? ''}T00:00:00.000Z`) + 2 * DAY_IN_MS;
      const same = left.findIndex(
        ({ kind, receivedAt }) => kind === replyKind && receivedAt.getTime() < until,
      );
      if (same === -1) return false;
      left.splice(same, 1);
      return true;
    }),
  );
}
