import type { Job } from '../jobs/job.js';
import type { StoredRequests } from '../ports/request-repository.js';
import type {
  DetailPart,
  DetailPrints,
  LetterId,
  SubjectDetails,
  TextDetails,
  TextName,
} from '../ports/upstream.js';
import type { ReadRequests } from './from-record.js';
import type { KnownDetails, KnownRequest, KnownText, RequestSummary } from './request.js';

/**
 * The same read, with the details that each text was written with. Upstream writes a text once. When the details
 * of the person change, it writes only those again of which nothing went, so the others keep the old ones.
 *
 * A text that is new since the last read has the details of now, if those that are in it are the same as they were
 * then. In all other cases nobody can tell, and the text is kept without them.
 */
export function withDetails(
  stored: StoredRequests,
  read: ReadRequests,
  /** The one job that lies between what is stored and this read, when it changed the details. */
  change: Pick<Job, 'startedAt'> | undefined,
  /** False when this record does not follow on what is stored. */
  isNext: boolean,
): ReadRequests {
  const known = new Map(stored.requests.map((request) => [request.ref, request]));
  const ofAnother = stored.requests.find(({ details }) => details !== undefined)?.details?.now;
  const isDamaged = stored.damaged.requests.length > 0;
  const detailsOf = (request: KnownRequest): KnownDetails | undefined => {
    const found = read.details.get(request.ref);
    if (found === undefined) return undefined;
    const { now } = found;
    const before = known.get(request.ref);
    const isKnown = before === undefined ? !isDamaged : before.details !== undefined;
    const then = before?.details?.now ?? ofAnother;
    const isNew = ({ has }: Pick<TextDetails, 'has'>): boolean =>
      isNext && isKnown && then !== undefined && isSame(then, now, has);
    const texts = found.texts.map((text): KnownText => {
      const { continues } = text;
      const written = {
        ...{ ...nameOf(text), text: text.text },
        ...(continues === undefined ? {} : { continues }),
      };
      const had = before?.details?.texts.find(
        (each) => isNamed(each, text) && each.text === text.text,
      );
      const isOfNow = isWrittenAgain(request, text) && !isForAnotherPlace(had, now);
      if (had !== undefined && !isOfNow) return { ...had, ...written };
      if (!isOfNow && !isNew(text)) return written;
      return {
        ...written,
        with: writtenWith(text.has, now),
        ...(text.isCertain === false ? { isCertain: false } : {}),
      };
    });
    const subjectOf = ({ text, has }: SubjectDetails): KnownDetails['subject'] => {
      const had = before?.details?.subject;
      // With another name it would be another subject. So what is known of it stays true.
      if (had?.text === text && had.with !== undefined) return had;
      // Before the app noted subjects, this one may have been there.
      const isFirstSeen = before === undefined || (had !== undefined && had.text !== text);
      const isOfNow = request.sentAt === undefined || (isFirstSeen && isNew({ has }));
      return isOfNow ? { text, with: writtenWith(has, now) } : { text };
    };
    const subject = found.subject && subjectOf(found.subject);
    const setAside = setAsideOf(before, request, read, now, isNext ? change : undefined);
    return { now, texts, ...(subject && { subject }), ...(setAside && { setAside }) };
  };
  return {
    ...read,
    requests: read.requests.map((request) => {
      const details = detailsOf(request);
      return details === undefined ? request : { ...request, details };
    }),
  };
}

const writtenWith = (has: readonly DetailPart[], now: DetailPrints): Partial<DetailPrints> => ({
  ...Object.fromEntries(has.map((part) => [part, now[part]])),
  ...(has.includes('place') && now.letter !== undefined ? { letter: now.letter } : {}),
});

/** Upstream writes it again with each change, as long as nothing went for the request. */
const isWrittenAgain = (
  { sentAt }: Pick<RequestSummary, 'sentAt'>,
  { what }: Pick<TextName, 'what'>,
): boolean => sentAt === undefined && what !== 'follow-up';

/**
 * Whether the words are those for another place, where the letter is another one. Upstream has not written it again
 * then: a newer version can have a place of its own for somebody whose details nobody has changed.
 */
const isForAnotherPlace = (had: KnownText | undefined, now: DetailPrints): boolean => {
  const { place, letter } = had?.with ?? {};
  return (
    place !== undefined &&
    letter !== undefined &&
    now.letter !== undefined &&
    place !== now.place &&
    letter !== now.letter
  );
};

const nameOf = ({ what, followUp }: TextName): TextName => ({
  what,
  ...(followUp === undefined ? {} : { followUp }),
});
const isNamed = (one: TextName, other: TextName): boolean =>
  one.what === other.what && one.followUp === other.followUp;

const isSame = (one: DetailPrints, other: DetailPrints, parts: readonly DetailPart[]): boolean =>
  OF_PERSON.every((part) => !parts.includes(part) || one[part] === other[part]);
const OF_PERSON: readonly DetailPart[] = ['name', 'addresses', 'where', 'place'];

/** What upstream set aside because the person lives elsewhere now. */
function setAsideOf(
  before: KnownRequest | undefined,
  { log, ref }: KnownRequest,
  read: ReadRequests,
  now: DetailPrints,
  change: Pick<Job, 'startedAt'> | undefined,
): KnownDetails['setAside'] {
  const newest = read.setAside.get(ref);
  if (before?.details === undefined || newest === undefined) return undefined;
  const { line, what } = newest;
  if (line >= before.log.length) {
    const at = change?.startedAt;
    return at !== undefined && before.details.now.place !== now.place
      ? { line, what, at }
      : undefined;
  }
  const kept = before.details.setAside;
  const isOver =
    read.waiting.some((letter) => letter.ref === ref && letter.followUp !== undefined) ||
    (read.went.get(ref)?.wentLines.some((went) => went.line > line) ?? false);
  // Upstream may write to the company again when they live elsewhere once more.
  const isSamePlace = before.details.now.place === now.place;
  return kept?.line === line && log[line] === before.log[line] && isSamePlace && !isOver
    ? kept
    : undefined;
}

/** Whether `withDetails` has to know which job it was. Nearly always nothing of this kind is new. */
export const isAnySetAside = (stored: StoredRequests, read: ReadRequests): boolean =>
  stored.requests.some(({ details, log, ref }) => {
    const line = read.setAside.get(ref)?.line;
    return details !== undefined && line !== undefined && line >= log.length;
  });

/** The one job among `jobsSince`, if it changed the details. Any other can set a follow-up aside for somebody. */
export const changeAmong = (since: readonly Job[] | undefined): Job | undefined =>
  since?.length === 1 ? since.find(({ kind }) => kind === 'update_profile') : undefined;

/** What a text says about the person that is different by now. */
export interface OldDetails {
  /** False when nobody can tell. Then `changed` is what changed since, if anybody knows. */
  readonly isCertain: boolean;
  readonly changed: readonly OldPart[];
  /** The newest details are not with the removal tool yet, and it writes the texts. */
  readonly isBehind?: true;
}
/**
 * `place` is where the person lives. `law` is the one that a first letter names, and `authority` is where a final
 * notice says that the person will complain. Both can change for somebody who lives where they did.
 */
export type OldPart = 'name' | 'addresses' | 'place' | 'law' | 'authority';

const SHOWN: Readonly<Record<DetailPart, OldPart>> = {
  name: 'name',
  addresses: 'addresses',
  where: 'place',
  place: 'law',
  law: 'authority',
};

export const textOfLetter = ({ followUp }: LetterId): TextName =>
  followUp === undefined ? { what: 'letter' } : { what: 'follow-up', followUp };

/** Undefined when this text, which waits, has the details of now. */
export function oldDetailsOf(
  /** Undefined when it is not known. */
  request: Pick<RequestSummary, 'sentAt' | 'details'> | undefined,
  name: TextName,
  /** From `FolderDetails`: the removal tool does not have the details of now, or nobody knows whether it has. */
  isBehind: boolean,
): OldDetails | undefined {
  // What is known of the texts is about the details that the removal tool has.
  if (isBehind) return { isCertain: false, changed: [], isBehind };
  if (request !== undefined && isWrittenAgain(request, name)) return undefined;
  const { now, texts = [] } = request?.details ?? {};
  const text = texts.find((each) => isNamed(each, name));
  if (now === undefined || text?.with === undefined) return { isCertain: false, changed: [] };
  const { isCertain = true, with: then } = text;
  const differs = [...OF_PERSON, 'law' as const].filter(
    (part) => then[part] !== undefined && then[part] !== now[part],
  );
  if (differs.length === 0) return undefined;
  // The choice for another place changes a letter only when its words would be others there.
  const isUnclear = then.letter === undefined || now.letter === undefined;
  const changed = differs.filter(
    (part) => part !== 'place' || (!isUnclear && then.letter !== now.letter),
  );
  if (changed.length > 0) return { isCertain, changed: changed.map((part) => SHOWN[part]) };
  return isUnclear ? { isCertain: false, changed: [] } : undefined;
}

/**
 * Whether the subject of this follow-up has an earlier name of the person, because it continues that of the first
 * letter. False when nobody knows. The name is looked for in no subject: it can be a part of another word.
 */
export function hasOldNameInSubject(
  /** Undefined when it is not known. */
  request: Pick<RequestSummary, 'details'> | undefined,
  name: TextName,
  /** As for `oldDetailsOf`. */
  isBehind: boolean,
): boolean {
  const { now, subject, texts = [] } = request?.details ?? {};
  const text = texts.find((each) => isNamed(each, name));
  if (isBehind || now === undefined || subject === undefined) return false;
  if (name.what !== 'follow-up' || text?.continues !== subject.text) return false;
  return subject.with?.name !== undefined && subject.with.name !== now.name;
}
