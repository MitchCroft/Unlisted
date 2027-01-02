import type { IsoTime, RequestAnswer, ReplyLine, TimelineEntry } from '@unlisted/core';
import type { EventSign } from '../ui/index.js';
import { saidText } from './meaning-texts.js';
import { texts } from './texts.js';

/** Something that happened, in the words of this app. */
export interface Happened {
  readonly key: string;
  readonly at: IsoTime | undefined;
  readonly title: string;
  readonly small: string | undefined;
  readonly sign: EventSign;
  /** What was written, as plain text. */
  readonly text: string | undefined;
  /** What the company wrote. Its text is asked for when somebody opens it. */
  readonly reply: ReplyLine | undefined;
}

/** In plain words. A word that this version does not know is one that it cannot place. */
export const meaningOf = (kind: string): string =>
  Object.hasOwn(texts.meaning, kind) ? (texts.meaning[kind] ?? texts.unclear) : texts.unclear;

/** Whether there is a text to ask for. Anything else is the reason why not, and can be a new one. */
export const hasText = ({ text }: ReplyLine): boolean => text === 'kept' || text === 'pasted';

export const whyNoText = ({ text }: ReplyLine): string => {
  const reasons: Readonly<Record<string, string>> = texts.noText;
  return Object.hasOwn(reasons, text) ? (reasons[text] ?? texts.noTextHere) : texts.noTextHere;
};

/**
 * Everything that happened, the oldest first, and then what is written and waits. The lines that the
 * removal tool wrote are not among them: they stand under the details for experts, in its own words.
 * `isOwner` is whether this is for the owner of the person, who alone sets a reminder aside.
 */
export function happenedIn(
  { timeline, waiting }: RequestAnswer,
  isOwner: boolean,
): readonly Happened[] {
  return [
    ...timeline.flatMap((entry, at) => {
      const one = happened(entry, isOwner);
      // A reply keeps its key when another one comes before it.
      const key = entry.kind === 'reply' ? entry.reply.id : `${String(at)} ${entry.kind}`;
      return one === undefined ? [] : [{ key, ...one }];
    }),
    ...waiting.map((letter, at) => ({
      key: `waits ${String(at)}`,
      at: undefined,
      title: letter.goesAgain === undefined ? texts.letterWaits[letter.kind] : texts.againWaits,
      small: letter.notCovered === true ? texts.waitsInVain : texts.waits,
      sign: 'waits' as const,
      text: letter.text,
      reply: undefined,
    })),
  ];
}

function happened(entry: TimelineEntry, isOwner: boolean): Omit<Happened, 'key'> | undefined {
  switch (entry.kind) {
    case 'note':
      return undefined;
    case 'letter': {
      const { countedAsSent, kind, to, text } = entry.letter;
      const address = to === undefined ? undefined : texts.to(to);
      const isReminder = kind === 'reminder' || kind === 'final-notice';
      return {
        at: entry.at,
        ...(countedAsSent === true
          ? {
              title: texts.letterCounted[kind],
              small: address === undefined ? texts.counted : `${texts.counted} ${address}`,
              sign: 'counted',
            }
          : {
              title: texts.letterWent[kind],
              small: address,
              sign: isReminder ? 'reminded' : 'went',
            }),
        text,
        reply: undefined,
      };
    }
    case 'letter-not-sent':
      return {
        at: entry.at,
        title: texts.againNotSent,
        small: entry.to === undefined ? undefined : texts.to(entry.to),
        sign: 'app',
        text: undefined,
        reply: undefined,
      };
    case 'reminder-left-out':
      return {
        at: entry.at,
        title: isOwner ? texts.reminderLeftOut : texts.reminderLeftOutByOwner,
        small: undefined,
        sign: 'app',
        text: undefined,
        reply: undefined,
      };
    case 'form':
      return {
        at: entry.at,
        title: texts.formSent,
        small: undefined,
        sign: 'went',
        text: entry.text,
        reply: undefined,
      };
    case 'reply':
      return {
        at: entry.at,
        title: meaningOf(entry.reply.kind),
        small:
          [
            hasText(entry.reply) ? undefined : whyNoText(entry.reply),
            entry.reply.mayBeTwice === true ? texts.mayBeTwice : undefined,
            entry.reply.said === undefined ? undefined : `${saidText(entry.reply.said)}.`,
          ]
            .filter((words) => words !== undefined)
            .join(' ') || undefined,
        sign: 'wrote',
        text: undefined,
        reply: entry.reply,
      };
  }
}

type Note = Extract<TimelineEntry, { readonly kind: 'note' }>;
export const notesIn = ({ timeline }: RequestAnswer): readonly Note[] =>
  timeline.filter((entry) => entry.kind === 'note');
