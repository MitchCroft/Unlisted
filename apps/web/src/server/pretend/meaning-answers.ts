import {
  canHaveMeaning,
  isDecline,
  type CanSayMeaning,
  type MeaningWord,
  type ReplyAnswer,
  type ReplyLine,
  type RequestAnswer,
  type SaidAnswer,
  type WaitingLetterAnswer,
} from '@unlisted/core';
import { markOf } from './by-hand-answers.js';
import { refuse } from './refused.js';
import { NOW, nameOf, sameLetter, waitingLetter, type PersonWorld } from './world.js';

/** What a company has settled is not opened again by what somebody says. */
const SETTLED: ReadonlySet<string> = new Set(['done', 'no_record', 'bounced', 'id_wall']);
/** These end what reminders are for. */
export const ENDS_IT: ReadonlySet<MeaningWord> = new Set<MeaningWord>([
  'deleted',
  'nothing',
  'refused',
]);

const repliesTo = ({ timeline }: RequestAnswer): readonly ReplyLine[] =>
  timeline.flatMap((entry) => (entry.kind === 'reply' ? [entry.reply] : []));
const wordOf = (reply: ReplyAnswer): MeaningWord | undefined => reply.said?.meaning;

/** What the page needs to offer the buttons, as the real server says it. */
export function canSay(of: PersonWorld, reply: ReplyAnswer): CanSayMeaning | undefined {
  const { mayDo } = of.person;
  const isOwner = mayDo === 'everything';
  if (mayDo === 'view' || reply.text === 'for-owner-only') return undefined;
  if (reply.content === undefined && !isOwner) return undefined;
  const request = of.requests.find(({ ref }) => ref === reply.ref);
  if (request === undefined || SETTLED.has(request.expert.state)) return undefined;
  // A receipt and a link change nothing about what counts.
  const last = repliesTo(request).findLast(
    ({ kind }) => !['received', 'bounced', 'click_link'].includes(kind),
  );
  if (last?.id !== reply.id || !canHaveMeaning(reply.kind)) return undefined;
  const { waiting } = request;
  const noLongerHandled = of.noLongerHandled?.get(request.ref);
  const isGoing =
    noLongerHandled === undefined || (noLongerHandled === 'left-out' && waiting.some(isDecline));
  const noAnswerBecause = isGoing ? whyNoAnswer(request) : 'nothing-goes';
  return {
    mark: markOf(
      JSON.stringify([
        reply.content?.text,
        wordOf(reply),
        waiting.map(({ fingerprint }) => fingerprint),
      ]),
    ),
    takesOut: waiting.map(nameOf),
    ...(noAnswerBecause === undefined ? {} : { noAnswerBecause }),
    ...(noLongerHandled === undefined ? {} : { noLongerHandled }),
  };
}

function whyNoAnswer({
  expert,
  timeline,
  via,
  waiting,
}: RequestAnswer): CanSayMeaning['noAnswerBecause'] {
  if (waiting.some(isDecline)) return undefined;
  if (timeline.some((entry) => entry.kind === 'letter' && entry.letter.kind === 'answer')) {
    return 'went-before';
  }
  if (waiting.some(({ kind }) => kind !== 'reminder')) return 'another-waits';
  if (via !== 'email') return 'not-by-mail';
  return expert.bouncedTo === undefined ? undefined : 'no-address';
}

/** What is to be done for a choice. Undefined when the same counts already. */
export interface ToDoForIt {
  readonly said: SaidAnswer;
  readonly request: RequestAnswer;
  /** These are taken out. */
  readonly out: readonly WaitingLetterAnswer[];
  /** The answer that declines is written. */
  readonly writes: boolean;
  readonly noAnswerBecause: CanSayMeaning['noAnswerBecause'];
}

/** Says no as the real server, or what has to happen. */
export function checkMeaning(
  of: PersonWorld,
  reply: ReplyAnswer,
  { meaning, seen }: { readonly meaning: MeaningWord; readonly seen: string },
): ToDoForIt {
  const can = canSay(of, reply);
  const request = of.requests.find(({ ref }) => ref === reply.ref);
  if (can === undefined || request === undefined) throw refuse('changed-since');
  const said = { meaning, by: { is: 'you' }, at: NOW } as const;
  if (can.mark !== seen) {
    if (reply.said?.meaning !== meaning) throw refuse('changed-since');
    return { said: reply.said, request, out: [], writes: false, noAnswerBecause: undefined };
  }
  if (can.takesOut.length > 0 && of.person.mayDo !== 'everything') {
    throw refuse('only-the-owner', 403);
  }
  if (meaning === 'not-sure' && reply.said === undefined) throw refuse('changed-since');
  const { noAnswerBecause } = can;
  const { waiting } = request;
  const isDetails = meaning === 'details';
  return {
    said: reply.said?.meaning === meaning ? reply.said : said,
    request,
    out: isDetails ? [] : ENDS_IT.has(meaning) ? waiting : waiting.filter(isDecline),
    writes: isDetails && noAnswerBecause === undefined && !waiting.some(isDecline),
    noAnswerBecause: isDetails ? noAnswerBecause : undefined,
  };
}

/** The choice beside the reply, in the history and for the request. */
export function withSaid(request: RequestAnswer, replyId: string, said: SaidAnswer): RequestAnswer {
  const { said: _, reminderKeptBack, toDo: __, ...rest } = request;
  const ends = ENDS_IT.has(said.meaning);
  const keptBack = ends ? 'said' : reminderKeptBack === 'said' ? undefined : reminderKeptBack;
  return {
    ...rest,
    toDo: undefined,
    ...(said.meaning === 'not-sure' ? {} : { said: { ...said, meaning: said.meaning, replyId } }),
    ...(keptBack === undefined ? {} : { reminderKeptBack: keptBack }),
    // One that is kept back is shown to nobody, also before it is taken out.
    waiting: ends ? rest.waiting.filter(({ kind }) => kind !== 'reminder') : rest.waiting,
    timeline: rest.timeline.map((entry) =>
      entry.kind === 'reply' && entry.reply.id === replyId
        ? { ...entry, reply: { ...entry.reply, said, isRead: true, waitsToBeRead: false } }
        : entry,
    ),
  };
}

/** The answer that declines. It takes the place of a reminder that waits. */
export function writeDecline(of: PersonWorld, { ref, company }: RequestAnswer): void {
  const letter = {
    ...waitingLetter(0, { kind: 'answer', followUp: 'answer-form_details', ref, company }),
    subject: 'Re: Request to delete my personal data',
    text: `To ${company},\n\nI do not wish to provide additional personal information.\n\nZoe Example`,
    fingerprint: `decline-${ref}`,
  };
  const isReminder = (one: WaitingLetterAnswer) => one.ref === ref && one.kind === 'reminder';
  of.letters = [
    ...of.letters.filter((one) => !isReminder(one) && !sameLetter(one, letter)),
    letter,
  ];
  of.listVersion += 1;
  of.requests = of.requests.map((one) => (one.ref === ref ? { ...one, waiting: [letter] } : one));
}
