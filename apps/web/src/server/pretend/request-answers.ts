import type {
  Bucket,
  LetterName,
  RequestLine,
  RunAnswer,
  WhatToDo,
  WhyNotSend,
} from '@unlisted/core';
import type { Answers } from './answers.js';
import { Refused, refuse } from './refused.js';
import { NOW, lineOf, nameOf, run, sameLetter, type PersonWorld, type World } from './world.js';

interface Shown extends LetterName {
  readonly fingerprint: string;
}

const bucketOf = ({ status }: PersonWorld['requests'][number]): Bucket | 'unknown' =>
  status.kind === 'mapped' ? status.bucket : 'unknown';

function whyNotSend({ person, mailbox, letters }: PersonWorld): WhyNotSend | undefined {
  if (person.mayDo !== 'everything') return 'only-the-owner';
  if (!person.hasConsent) return 'no-consent';
  if (letters.some(({ isChosen }) => !isChosen)) return 'not-chosen';
  if (mailbox.state === 'none') return 'no-mailbox';
  return mailbox.test.state === 'passed' ? undefined : 'mailbox-not-tested';
}

/** Starts something, which is done at once. */
function start(world: World, of: PersonWorld, kind: RunAnswer['kind']): RunAnswer {
  const started = run(world.newId('run'), kind);
  of.runs = [started, ...of.runs];
  return started;
}

/** Those of the waiting letters that were on the screen, exactly as they were there. */
function shownLetters(of: PersonWorld, shown: readonly Shown[]): PersonWorld['letters'] {
  const letters = of.letters.filter((letter) =>
    shown.some((one) => sameLetter(one, letter) && one.fingerprint === letter.fingerprint),
  );
  if (letters.length !== shown.length) throw refuse('letters-changed');
  return letters;
}

function form(of: PersonWorld, ref: string, fingerprint: string): void {
  const shown = found(of.requests.find((request) => request.ref === ref)?.form);
  if (shown.fingerprint !== fingerprint) throw refuse('letters-changed');
}

function takeOut(of: PersonWorld, letters: readonly LetterName[]): void {
  of.letters = of.letters.filter((one) => !letters.some((other) => sameLetter(one, other)));
  of.listVersion += 1;
}

/** The most urgent first. What needs nobody, but can be done, comes last. */
const URGENCY: readonly (WhatToDo | undefined)[] = [
  'check-letter',
  'details',
  'read-reply',
  'fill-in-form',
  'send-by-hand',
  'look',
  'identity',
  'complain',
  undefined,
];
const urgency = ({ toDo }: RequestLine): number => URGENCY.indexOf(toDo);

const found = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Refused(404);
  return value;
};

const contains = (company: string, search = ''): boolean =>
  company.toLowerCase().includes(search.toLowerCase());

export const requestAnswers: Answers<
  | 'overview'
  | 'requests'
  | 'request'
  | 'runs'
  | 'letters'
  | 'sendLetters'
  | 'sending'
  | 'sayWhatWent'
  | 'setAsideLetters'
  | 'markLetterSent'
  | 'sentLetters'
  | 'replies'
  | 'lookForReplies'
  | 'reply'
  | 'markReplyRead'
  | 'sayWhatReplyMeans'
  | 'pasteReplyText'
  | 'addReply'
  | 'sayFormSubmitted'
  | 'reportForm'
> = {
  overview: ({ of }) => {
    const count = (bucket: Bucket | 'unknown') =>
      of.requests.filter((request) => bucketOf(request) === bucket).length;
    const lines = of.requests.map(lineOf);
    return {
      readAt: of.requests.length === 0 ? undefined : NOW,
      counts: {
        needs_you: count('needs_you'),
        waiting_on_broker: count('waiting_on_broker'),
        they_say_resolved: count('they_say_resolved'),
        needs_escalation: count('needs_escalation'),
        closed: count('closed'),
      },
      unknown: count('unknown'),
      toDo: lines.filter(({ toDo }) => toDo !== undefined).sort((a, b) => urgency(a) - urgency(b)),
      next: lines
        .filter(({ next }) => next !== undefined)
        .sort((a, b) => (a.next?.at ?? '').localeCompare(b.next?.at ?? '')),
      running: undefined,
      stuck:
        of.person.details === undefined
          ? 'no-details'
          : !of.person.hasConsent
            ? 'no-consent'
            : undefined,
      hold: undefined,
      damaged: 0,
      ...of.work,
    };
  },

  requests: ({ of, asks: { query } }) => {
    const { bucket, search, sort } = query ?? {};
    const requests = of.requests
      .filter((request) => bucket === undefined || bucketOf(request) === bucket)
      .filter(({ company }) => contains(company, search))
      .map(lineOf);
    if (sort === undefined || sort === 'urgent') requests.sort((a, b) => urgency(a) - urgency(b));
    if (sort === 'company') requests.sort((a, b) => a.company.localeCompare(b.company));
    if (sort === 'newest' || sort === 'oldest') {
      requests.sort((a, b) => (a.sentAt ?? '').localeCompare(b.sentAt ?? ''));
      if (sort === 'newest') requests.reverse();
    }
    return { requests, total: of.requests.length, damaged: of.work?.damaged ?? 0, readAt: NOW };
  },

  request: ({ of, asks: { params } }) => found(of.requests.find(({ ref }) => ref === params.ref)),

  runs: ({ of }) => ({ runs: of.runs }),

  letters: ({ of }) => ({
    listVersion: String(of.listVersion),
    detailsVersion: of.person.detailsVersion,
    letters: of.letters,
    hasLetters: of.person.hasLetters,
    today: { limit: 50, left: 50 },
    whyNotSend: whyNotSend(of),
    damaged: 0,
  }),

  sendLetters: ({ world, of, asks: { body } }) => {
    // A second press starts nothing.
    if (of.sending.state === 'running') return of.sending;
    const why = whyNotSend(of);
    if (why === 'only-the-owner' || why === 'no-consent') throw refuse(why);
    if (why !== undefined) throw refuse('set-up-not-finished');
    const named = [...body.letters, ...body.setAside];
    const list = of.letters.filter(({ byHandOnly }) => !byHandOnly);
    const isSame =
      body.listVersion === String(of.listVersion) &&
      body.basedOn === of.person.detailsVersion &&
      shownLetters(of, named).every(({ byHandOnly }) => !byHandOnly) &&
      named.length === list.length;
    if (!isSame) throw refuse('letters-changed');
    const isIn = (names: readonly LetterName[]) =>
      list.filter((letter) => names.some((one) => sameLetter(one, letter))).map(nameOf);
    const [went, setAside] = [isIn(body.letters), isIn(body.setAside)];
    takeOut(of, named);
    of.sent = [
      ...went.map((letter) => ({ ...letter, at: NOW, kind: 'first-letter', how: 'mail' }) as const),
      ...of.sent,
    ];
    ended.set(of, { went, setAside });
    of.sending = { state: 'running', id: world.newId('send'), went: [], of: went.length };
    return of.sending;
  },

  sending: ({ of }) => {
    const result = ended.get(of);
    // It takes until somebody asks how it went.
    if (of.sending.state === 'running' && result !== undefined) {
      of.sending = {
        state: 'ended',
        id: of.sending.id,
        at: NOW,
        ...result,
        notDelivered: [],
        doubtful: [],
        refused: [],
        refusedWhenAsked: [],
        stillWait: of.letters.length,
        stopped: undefined,
        open: [],
        mayHaveGone: 'none',
      };
    }
    return of.sending;
  },

  sayWhatWent: ({ of, asks: { body } }) => {
    if (of.sending.state !== 'ended' || of.sending.id !== body.sendId)
      throw refuse('letters-changed');
    const isNamed = (letter: LetterName) => body.letters.some((one) => sameLetter(one, letter));
    const open =
      body.said === 'cannot-tell'
        ? of.sending.open.map((letter) =>
            isNamed(letter) ? ({ ...letter, said: 'cannot-tell' } as const) : letter,
          )
        : of.sending.open.filter((letter) => !isNamed(letter));
    of.sending = { ...of.sending, open };
    return of.sending;
  },

  setAsideLetters: ({ world, of, asks: { body } }) => {
    takeOut(of, shownLetters(of, body.letters));
    return start(world, of, 'act');
  },

  markLetterSent: ({ world, of, asks: { body } }) => {
    const [letter] = shownLetters(of, [body]);
    if (letter === undefined) throw refuse('letters-changed');
    takeOut(of, [body]);
    of.sent = [{ ...nameOf(letter), at: NOW, kind: letter.kind, how: 'by-hand' }, ...of.sent];
    return start(world, of, 'act');
  },

  sentLetters: ({ of, asks: { query } }) => ({
    sent: of.sent.filter(({ company }) => contains(company, query?.search)),
    damaged: 0,
  }),

  replies: ({ of, asks: { query } }) => ({
    replies: of.replies
      .filter(({ waitsToBeRead }) => query?.show !== 'to-read' || waitsToBeRead)
      .map(({ content: _, answerToSendByHand: __, ...line }) => line),
    look: of.runs.find(({ kind }) => kind === 'read_replies'),
    unclearMail: {
      count: 1,
      subjects: of.person.mayDo === 'view' ? undefined : ['A made-up newsletter'],
    },
    choiceIsDamaged: false,
  }),

  lookForReplies: ({ world, of }) => start(world, of, 'read_replies'),

  reply: ({ of, asks: { params } }) => found(of.replies.find(({ id }) => id === params.replyId)),

  markReplyRead: ({ of, asks: { params } }) => {
    found(of.replies.find(({ id }) => id === params.replyId));
    of.replies = of.replies.map((reply) =>
      reply.id === params.replyId ? { ...reply, isRead: true, waitsToBeRead: false } : reply,
    );
    return undefined;
  },

  sayWhatReplyMeans: ({ world, of, asks: { params } }) => {
    found(of.replies.find(({ id }) => id === params.replyId));
    return start(world, of, 'act');
  },

  pasteReplyText: ({ of, asks: { params, body } }) => {
    const reply = found(of.replies.find(({ id }) => id === params.replyId));
    const pasted = {
      ...reply,
      text: 'pasted',
      content: { sender: '', subject: '', text: body.text, isCut: false, hasAttachments: false },
    } as const;
    of.replies = of.replies.map((one) => (one === reply ? pasted : one));
    return pasted;
  },

  addReply: ({ world, of }) => start(world, of, 'act'),

  sayFormSubmitted: ({ world, of, asks: { params, body } }) => {
    form(of, params.ref, body.fingerprint);
    return start(world, of, 'act');
  },

  reportForm: ({ world, of, asks: { params, body } }) => {
    form(of, params.ref, body.fingerprint);
    return start(world, of, 'act');
  },
};

/** What a send that is on will have done. */
const ended = new WeakMap<
  PersonWorld,
  {
    readonly went: readonly ReturnType<typeof nameOf>[];
    readonly setAside: readonly ReturnType<typeof nameOf>[];
  }
>();
