import type { RequestRef } from '../ids.js';
import type { TextHash } from '../ports/text-hash.js';
import type { LetterId } from '../ports/upstream.js';
import type { ReplySummary } from '../replies/reply.js';
import { fingerprintOf } from '../sending/fingerprints.js';
import { letterName } from '../sending/sending.js';
import type { KeptLetter, KnownRequest } from './request.js';

/** A letter of a send of which somebody said something, after nobody knew whether it went. */
export interface AnsweredLetter extends LetterId {
  readonly brokerName: string;
  /** `fingerprintOf` the letter that was to go. */
  readonly fingerprint: string;
  /** The last thing that was said: one of `ANSWERS`, unless it is damaged. */
  readonly said: string;
}

/** What is known of a request that has a letter that only counts as sent. */
export interface CountedRequest {
  /** Its newest first letter is one. */
  readonly isFirst?: true;
  /** Its newest reminder is one. */
  readonly isReminder?: true;
  /** Its newest answer is one. */
  readonly isAnswer?: true;
  /**
   * Nothing went for certain that the company could have got, and it has not answered either. What went before
   * the newest first letter does not count once a letter of the request came back.
   */
  readonly isOnly?: true;
}

/**
 * The letters that count as sent after a crash, because nobody could tell whether they went. No page may say of
 * one that it went, and no complaint is offered because a company did not answer one (0024, #589).
 */
export interface CountedAsSent {
  /** They are those of `sent` that were given, as the same objects. */
  readonly letters: ReadonlySet<KeptLetter>;
  readonly requests: ReadonlyMap<RequestRef, CountedRequest>;
}

export const NONE_COUNTED: CountedAsSent = { letters: new Set(), requests: new Map() };

export interface CountedFacts {
  readonly requests: readonly Pick<
    KnownRequest,
    'ref' | 'state' | 'via' | 'reminder' | 'lastLetterId' | 'bouncedTo'
  >[];
  /** Oldest first. */
  readonly sent: readonly KeptLetter[];
  /** From `SendingRepository.listAnswered`, read after the letters. */
  readonly answered: readonly AnsweredLetter[];
  readonly replies: readonly Pick<ReplySummary, 'ref' | 'kind'>[];
}

/** After these it waited again, or nobody has said yet what counts. */
const COUNTS_FOR_NOTHING: readonly string[] = ['did-not-go', 'cannot-tell', 'send-again'];

/**
 * Whether what was said leaves open whether the letter went. `close-anyway` took the place of "it went" or of
 * "count it as sent", and nothing stored tells which, so it does.
 */
export const isSaidToCount = ({ said }: Pick<AnsweredLetter, 'said'>): boolean =>
  said !== 'went' && !COUNTS_FOR_NOTHING.includes(said);

export function countedAsSent(facts: CountedFacts, hash: TextHash): CountedAsSent {
  const { requests, replies, sent } = facts;
  const letters = new Set<KeptLetter>();
  for (const its of byName(sent).values()) {
    for (const letter of countedOf(its, facts, hash)) letters.add(letter);
  }
  if (letters.size === 0) return NONE_COUNTED;
  const cameBackTo = new Set(
    replies.filter(({ kind }) => kind === 'bounced').map(({ ref }) => ref),
  );
  const answeredBy = new Set(
    replies.filter(({ kind }) => kind !== 'bounced').map(({ ref }) => ref),
  );
  const known = requests.flatMap((request): (readonly [RequestRef, CountedRequest])[] => {
    const { bouncedTo, ref, reminder, state, via } = request;
    const its = sent.filter((letter) => letter.ref === ref);
    if (!its.some((letter) => letters.has(letter))) return [];
    const isCounted = (kind: KeptLetter['kind']): boolean => {
      const last = its.findLast((letter) => letter.kind === kind);
      return last !== undefined && letters.has(last);
    };
    const hasReminded = reminder === 'sent' || reminder === 'no_further';
    // Any other state says that the company wrote something, or the person submitted a form.
    const isSilent = state === 'sent' && via !== 'form' && !answeredBy.has(ref);
    // Only the last address that failed is known, so after one nothing older is sure to have arrived.
    const hasCameBack = bouncedTo !== undefined || cameBackTo.has(ref);
    const since = hasCameBack ? its.findLastIndex(({ kind }) => kind === 'first-letter') : 0;
    const isOnly = isSilent && its.every((letter, at) => at < since || letters.has(letter));
    return [
      [
        ref,
        {
          ...(isCounted('first-letter') ? { isFirst: true } : {}),
          ...(hasReminded && isCounted('reminder') ? { isReminder: true } : {}),
          ...(isCounted('answer') ? { isAnswer: true } : {}),
          ...(isOnly ? { isOnly } : {}),
        },
      ],
    ];
  });
  return { letters, requests: new Map(known) };
}

/** Of letters with one name, those that only count as sent. */
function countedOf(
  sent: readonly KeptLetter[],
  { answered, requests }: CountedFacts,
  hash: TextHash,
): readonly KeptLetter[] {
  const [one] = sent;
  // The app notes when a letter went, and it does that for no letter that was in doubt.
  const withoutTime = sent.filter(({ sentAt }) => sentAt === undefined);
  if (one === undefined || withoutTime.length === 0) return [];
  const answers = answered.filter(
    (each) => letterName(each) === letterName(one) && !COUNTS_FOR_NOTHING.includes(each.said),
  );
  const printOf = new Map(withoutTime.map((letter) => [letter, printed(letter, hash)]));
  const prints = new Set(printOf.values());
  // Its own letter is not there word for word, as when the list was written anew from upstream's record.
  const isAnyLost = answers.some((each) => isSaidToCount(each) && !prints.has(each.fingerprint));
  const isMailed = requests.every(
    ({ lastLetterId, ref }) => ref !== one.ref || lastLetterId !== undefined,
  );
  return withoutTime.filter((letter) => {
    const its = answers.filter(({ fingerprint }) => fingerprint === printOf.get(letter));
    if (its.length > 0) return its.some(isSaidToCount);
    // Upstream's record said that it went. It says so as well of one that it was only told to count.
    return isAnyLost || (letter.to !== undefined && !isMailed);
  });
}

/** Undefined when the app does not know all of it. */
const printed = (letter: KeptLetter, hash: TextHash): string | undefined => {
  const { subject, to } = letter;
  return to === undefined || subject === undefined
    ? undefined
    : fingerprintOf({ ...letter, to, subject, byHandOnly: false }, hash);
};

function byName(letters: readonly KeptLetter[]): ReadonlyMap<string, readonly KeptLetter[]> {
  const groups = new Map<string, KeptLetter[]>();
  for (const letter of letters) {
    const name = letterName(letter);
    groups.set(name, [...(groups.get(name) ?? []), letter]);
  }
  return groups;
}
