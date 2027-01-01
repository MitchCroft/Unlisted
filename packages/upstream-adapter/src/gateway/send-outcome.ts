import type { LetterId, UpstreamRecord, WaitingLetter } from '@unlisted/core';

/** What became of a letter that upstream tried to send. */
export type Fate = 'sent' | 'bounced' | 'refused';

export interface Outcome {
  readonly letter: WaitingLetter;
  /** Left out when upstream wrote nothing about it. */
  readonly fate?: Fate;
  readonly waits: boolean;
}

/** One name for each letter that waits. */
export const nameOf = ({ ref, followUp }: LetterId): string =>
  JSON.stringify([ref, followUp ?? null]);

export const idOf = ({ ref, followUp }: LetterId): LetterId => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
});

/**
 * What one `fdb_send` did, from the record before and after it. Upstream saves the record after each
 * letter, so this is also right after a call that was cut off or failed. Its answer is not: there is
 * none then.
 *
 * `letters` are all that waited before, in upstream's order. What it writes about the letters of one
 * request comes in that same order.
 */
export function outcomes(
  letters: readonly WaitingLetter[],
  before: UpstreamRecord,
  after: UpstreamRecord,
): readonly Outcome[] {
  const waiting = new Set(after.waiting.map(nameOf));
  const fates = new Map<string, Fate>();
  for (const ref of new Set(letters.map((letter) => letter.ref))) {
    const ofRequest = letters.filter((letter) => letter.ref === ref);
    for (const [letter, fate] of fatesOf(ofRequest, newLines(ref, before, after))) {
      fates.set(nameOf(letter), fate);
    }
  }
  return letters.map((letter) => {
    const fate = fates.get(nameOf(letter));
    return {
      letter,
      waits: waiting.has(nameOf(letter)),
      ...(fate === undefined ? {} : { fate }),
    };
  });
}

/** An outcome, with what follows from the letters around it. */
export interface CallOutcome extends Outcome {
  /** The call was told to send it. All others only waited beside it. */
  readonly isInCall: boolean;
  /**
   * It is off the queue, and it or another one of its request bounced. Upstream takes the others off along
   * with that one, and tries none of them after it.
   */
  readonly isWithBounced: boolean;
}

/** What a call did with all that waited when it began, or has done so far. */
export function callOutcomes(
  inCall: readonly LetterId[],
  before: UpstreamRecord,
  after: UpstreamRecord,
): readonly CallOutcome[] {
  const names = new Set(inCall.map(nameOf));
  const all = outcomes(before.waiting, before, after);
  const bounced = new Set(all.filter(({ fate }) => fate === 'bounced').map((o) => o.letter.ref));
  return all.map((outcome) => {
    const { letter, waits } = outcome;
    return {
      ...outcome,
      isInCall: names.has(nameOf(letter)),
      isWithBounced: !waits && bounced.has(letter.ref),
    };
  });
}

/** Upstream ends a call after this many refusals in a row, and tries nothing after them. */
const MOST_REFUSED_IN_A_ROW = 3;

/** Whether a call ended because of that. */
export function endedInRefusals(all: readonly Outcome[]): boolean {
  const last = all.filter(({ fate }) => fate !== undefined).slice(-MOST_REFUSED_IN_A_ROW);
  return last.length === MOST_REFUSED_IN_A_ROW && last.every(({ fate }) => fate === 'refused');
}

/** The letters after the last one that upstream wrote something about. It went past all others. */
export const afterTheLast = (all: readonly CallOutcome[]): readonly CallOutcome[] =>
  all.slice(all.findLastIndex(({ fate }) => fate !== undefined) + 1);

/**
 * Whether upstream has been through all letters of a call that ended with an error.
 *
 * It takes the first letters after the follow-ups, and those that the mail server refused before after
 * all others. `first` is how many first letters it was told to take. It counts only those that it does
 * not keep back, and the record does not tell which ones these are. One that it passes over because another
 * one of its request bounced is among them.
 */
export function isThrough(
  all: readonly CallOutcome[],
  first: number,
  isNoMatter: (letter: WaitingLetter) => boolean,
): boolean {
  const isFirst = ({ letter }: Outcome): boolean => letter.followUp === undefined;
  const isTold = (each: CallOutcome): boolean =>
    each.fate !== undefined || (each.isWithBounced && each.isInCall);
  const firstTold = all.filter((each) => isFirst(each) && isTold(each)).length;
  return afterTheLast(all).every(
    (each) =>
      each.isWithBounced || (isFirst(each) && firstTold >= first) || isNoMatter(each.letter),
  );
}

/** The lines that the history of a request got, without their dates. */
export function newLines(
  ref: LetterId['ref'],
  before: UpstreamRecord,
  after: UpstreamRecord,
): readonly string[] {
  const logOf = ({ requests }: UpstreamRecord): readonly string[] =>
    requests.find((request) => request.ref === ref)?.log ?? [];
  return logOf(after)
    .slice(logOf(before).length)
    .map((line) => line.replace(/^\S+ {2}/, ''));
}

/** A first letter has no name there. */
const SENT = /^(?:Sent\. |(.+) sent\.$)/;

function* fatesOf(
  letters: readonly WaitingLetter[],
  lines: readonly string[],
): Generator<[WaitingLetter, Fate]> {
  const untold = [...letters];
  for (const line of lines) {
    const isRefused = line.startsWith('Your mail server refused this email: ');
    if (isRefused || line.startsWith('Bounced: ')) {
      const letter = untold.shift();
      if (letter !== undefined) yield [letter, isRefused ? 'refused' : 'bounced'];
      continue;
    }
    const sent = SENT.exec(line);
    if (sent === null) continue;
    // Only a follow-up is named.
    const at = untold.findIndex(({ followUp }) => inWords(followUp) === sent[1]);
    const letter = untold[at];
    if (letter === undefined) continue;
    yield [letter, 'sent'];
    // It has passed the letters before this one. With the first letter, which is the last of its
    // request, it also records the others as sent, although the mail server had refused them.
    untold.splice(0, at + 1);
  }
}

/** Upstream's name for a follow-up as it writes it in the history. */
function inWords(followUp: string | undefined): string | undefined {
  const words = followUp?.replaceAll(/[-_]/g, ' ').toLowerCase();
  return words === undefined ? undefined : words.charAt(0).toUpperCase() + words.slice(1);
}
