import {
  mayGoToday,
  type LettersToCheck,
  type MayGoToday,
  type NamedLetter,
  type RefusedLetter,
  type SaidToHaveGone,
  type SendingEnded,
  type WaitingLetterAnswer,
} from '@unlisted/core';
import { KINDS, partOf } from '../letters/letters.js';
import { texts as letterTexts, type KindText, type LetterKind } from '../letters/texts.js';
import { texts, type StopText } from './texts.js';

/** One letter with exactly these words. Another text at the same place is another letter. */
export const identityOf = (
  letter: Pick<WaitingLetterAnswer, 'ref' | 'followUp' | 'fingerprint'>,
): string => `${partOf(letter)} ${letter.fingerprint}`;

/**
 * Those that "Send" is about, in the order of the list. The others go only by hand, or the removal tool has no
 * checked way to their company.
 */
export const toCheck = (letters: LettersToCheck['letters']): readonly WaitingLetterAnswer[] =>
  KINDS.flatMap((kind) => letters.filter((letter) => letter.kind === kind && goesFromHere(letter)));

const goesFromHere = ({ byHandOnly, notCovered }: WaitingLetterAnswer): boolean =>
  !byHandOnly && notCovered !== true;

/**
 * Those that the removal tool leaves where they are. It can find a way at any time, and then they go with the
 * others. So the server wants them named too, although nobody is asked about them.
 */
export const notCoveredIn = (letters: LettersToCheck['letters']): readonly WaitingLetterAnswer[] =>
  letters.filter(({ byHandOnly, notCovered }) => !byHandOnly && notCovered === true);

/** What somebody set aside on this page: the name of each letter, and the words that it had then. */
export type Aside = ReadonlyMap<string, string>;

/** Whether somebody can decide that it does not go. */
export const canBeLeftOut = ({ goesAgain }: Pick<WaitingLetterAnswer, 'goesAgain'>): boolean =>
  goesAgain === undefined;

/**
 * One that says something else by now stays set aside, because nobody has said that it may go. One that goes
 * again by now does not, because the server would refuse that.
 */
export const asideIn = (aside: Aside, letters: LettersToCheck['letters']): ReadonlySet<string> =>
  new Set(
    letters.filter((letter) => aside.has(partOf(letter)) && canBeLeftOut(letter)).map(identityOf),
  );

/** Those that somebody set aside with other words. */
export const rewordedIn = (aside: Aside, letters: LettersToCheck['letters']): ReadonlySet<string> =>
  new Set(
    letters
      .filter((letter) => {
        const words = aside.get(partOf(letter));
        return words !== undefined && words !== letter.fingerprint && canBeLeftOut(letter);
      })
      .map(identityOf),
  );

export interface Plan {
  /** Every letter that was not set aside. All of them are approved together. */
  readonly stay: readonly WaitingLetterAnswer[];
  readonly aside: readonly WaitingLetterAnswer[];
  /** How many go now, and to how many companies. */
  readonly goes: number;
  readonly companies: number;
  /** By kind, in the order of the list, without those of which none goes. */
  readonly kinds: readonly { readonly kind: LetterKind; readonly count: number }[];
  /** Companies that learn something for the first time. */
  readonly firstTime: number;
  readonly today: MayGoToday;
}

/** What a press on "Send" would do now. */
export function planOf(list: LettersToCheck, isAside: ReadonlySet<string>): Plan {
  const all = toCheck(list.letters);
  const stay = all.filter((letter) => !isAside.has(identityOf(letter)));
  const aside = all.filter((letter) => isAside.has(identityOf(letter)));
  const today = mayGoToday(list.today, stay);
  const isFirst = ({ followUp }: WaitingLetterAnswer) => followUp === undefined;
  const followUps = today.followUpsHeldBack > 0 ? [] : stay.filter((letter) => !isFirst(letter));
  const first = stay.filter(isFirst).slice(0, today.firstLetters);
  const going = [...followUps, ...first];
  return {
    stay,
    aside,
    goes: going.length,
    companies: new Set(going.map(({ ref }) => ref)).size,
    kinds: KINDS.map((kind) => ({
      kind,
      count: going.filter((letter) => letter.kind === kind).length,
    })).filter(({ count }) => count > 0),
    firstTime: Math.min(
      first.length,
      stay.filter(
        (letter) =>
          isFirst(letter) &&
          letter.goesAgain === undefined &&
          letter.wentAlready === undefined &&
          letter.didNotWork !== 'mark-sent',
      ).length,
    ),
    today,
  };
}

/** "1 answer, 2 reminders and 8 first letters". */
export function kindsInWords(kinds: Plan['kinds']): string {
  const words = kinds.map(({ kind, count }) => letterTexts.kind[kind].count(count));
  const last = words.at(-1) ?? '';
  return words.length < 2 ? last : `${words.slice(0, -1).join(', ')}${texts.and}${last}`;
}

export const within = ({ company, kind }: NamedLetter): string => kindTexts(kind).within(company);

/** A newer server can have a kind that this page does not know. */
export const kindTexts = (kind: LetterKind): KindText =>
  Object.hasOwn(letterTexts.kind, kind) ? letterTexts.kind[kind] : letterTexts.kind.other;

export const stopTextOf = (why: string): StopText => {
  const all: Readonly<Record<string, StopText>> = texts.stop;
  return (Object.hasOwn(all, why) ? all[why] : undefined) ?? texts.stopUnknown;
};

/** The mail server was asked before anything went, or refused everybody: then that nothing went comes first. */
const NOTHING_FIRST: ReadonlySet<string> = new Set([
  'sender-refused',
  'addresses-refused',
  'sender-not-checked',
]);

export interface Ending {
  /** Every letter that was to go. */
  readonly all: number;
  readonly waits: number;
  /** Did not go, and do not wait any more. The server does not name them. */
  readonly elsewhere: number;
  /** Above the list. */
  readonly title: string;
  /** Above what to do now. */
  readonly headline: string;
  readonly lead: string;
  readonly everythingWent: boolean;
  /** The reason has a card of its own with this title. Without one, it is the headline already. */
  readonly reason: StopText | undefined;
  readonly reasonTitle: string;
}

/** Somebody could not tell whether these went, or closed the question. They count as sent. */
export const onlyCounted = ({ saidToHaveGone = [] }: SendingEnded): readonly SaidToHaveGone[] =>
  saidToHaveGone.filter(({ said }) => said !== 'went');

/**
 * Whether the mail server took a company when it was asked, after it had refused others. Otherwise the send
 * ends before any letter is tried.
 */
export const hasTakenAnother = ({
  notDelivered,
  refusedWhenAsked,
  stopped,
  went,
}: SendingEnded): boolean =>
  stopped?.why === 'addresses-refused' &&
  refusedWhenAsked.length > 0 &&
  notDelivered.length + went.length > 0;

/**
 * How a send ended, in words. It says "went" only for those of which the server says so, and that the mail
 * server took every letter only when it took all that were to go.
 */
export function endingOf(ended: SendingEnded, tookAnother = hasTakenAnother(ended)): Ending {
  const { notDelivered, open, refused, refusedWhenAsked, stillWait, stopped, toTell } = ended;
  const counted = onlyCounted(ended).length;
  const went = ended.went.length - counted;
  const asSaid = (ended.saidToHaveGone ?? []).length - counted;
  const waits = refused.length + refusedWhenAsked.length + stillWait.length;
  const doubts = open.length + toTell.length;
  const known = ended.went.length + waits + doubts + notDelivered.length;
  const all = Math.max(ended.of ?? known, known);
  const elsewhere = all - known;
  const noTurn = Math.min(ended.hadNoTurn ?? 0, stillWait.length);
  const withTurn = all - noTurn;
  const didNotGo = waits - noTurn + notDelivered.length + elsewhere;
  const reason = tookAnother ? texts.tookAnother : stopped && stopTextOf(stopped.why);
  // Without the number from the server, some can be missing.
  const serverTookAll = ended.of !== undefined && went === all && asSaid === 0;
  const nothingWent = ended.went.length === 0 && doubts === 0 && notDelivered.length === 0;
  // Of those that only count as sent nobody knows it either.
  const isSure = doubts + counted === 0;
  const isEveryOneWaiting = waits === all;
  const isReadable = ended.folderUnreadable !== true;
  const more = [
    ...(asSaid === 0 ? [] : [texts.asSaid(asSaid)]),
    ...(counted === 0 ? [] : [texts.onlyCounted(counted)]),
    ...(toTell.length === 0 ? [] : [texts.beingNoted(toTell.length)]),
    ...(elsewhere === 0 ? [] : [texts.elsewhere(elsewhere)]),
  ];
  const others = noTurn === 0 ? [] : [texts.hadNoTurn(noTurn)];
  const lead = (...first: readonly string[]) => [...first, ...more].join(' ');
  const says = (): Pick<Ending, 'headline' | 'lead' | 'reasonTitle'> => {
    const reasonTitle = reason?.title ?? '';
    if (serverTookAll && reason === undefined) {
      return { headline: texts.wentTitle(went), lead: texts.wentLead(went), reasonTitle };
    }
    if (nothingWent && reason !== undefined) {
      const still = waits === 0 ? [] : [texts.someWait(waits)];
      return NOTHING_FIRST.has(stopped?.why ?? '')
        ? {
            headline: isEveryOneWaiting ? texts.nothingWent : texts.noneWent,
            lead: isEveryOneWaiting ? texts.nothingLead(waits) : lead(...still, texts.notAgain),
            reasonTitle,
          }
        : {
            headline: reason.title,
            lead: isEveryOneWaiting ? texts.soNothing(waits) : lead(texts.soNone, ...still),
            reasonTitle: texts.aboutStop,
          };
    }
    if (reason !== undefined || open.length > 0) {
      const sums = texts.sums(went, waits, open.length, isSure, isReadable);
      return { headline: texts.halfway, lead: lead(sums), reasonTitle };
    }
    if (didNotGo > 0) {
      const gone = isSure && noTurn === 0 ? texts.othersWent(went) : texts.theseWent(went, isSure);
      return { headline: texts.didNotGo(didNotGo), lead: lead(gone, ...others), reasonTitle };
    }
    return { headline: title, lead: lead(...others), reasonTitle };
  };
  const title =
    went === 0
      ? open.length > 0
        ? isReadable
          ? texts.notSaid
          : texts.notReadable
        : toTell.length + counted > 0
          ? texts.lastTime
          : texts.noneWent
      : serverTookAll
        ? texts.allWent(went)
        : open.length > 0
          ? (isReadable ? texts.wentAndOpen : texts.wentAndNotReadable)(went, open.length)
          : went === withTurn || !isSure
            ? texts.onlyWent(went)
            : texts.someWent(went, withTurn);
  return {
    ...{ all, waits, elsewhere, title },
    ...says(),
    everythingWent: went > 0 && went === withTurn && stopped === undefined,
    reason,
  };
}

/** Those that the mail server refused and that still wait exactly like that. */
export const stillThere = (
  refused: readonly RefusedLetter[],
  letters: LettersToCheck['letters'],
): readonly RefusedLetter[] => {
  const now = new Set(letters.map(identityOf));
  return refused.filter((letter) => now.has(identityOf(letter)));
};
