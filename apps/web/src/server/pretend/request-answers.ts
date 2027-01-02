import {
  DAYS_AFTER_REMINDER,
  mapStatus,
  mayGoToday,
  type Bucket,
  type KeptBackReason,
  type LetterName,
  type LettersToCheck,
  type NamedLetter,
  type RequestAnswer,
  type RequestLine,
  type RunAnswer,
  type SaidToHaveGone,
  type SendingEnded,
  type SentLine,
  type WhatToDo,
  type WhyNotSend,
} from '@unlisted/core';
import type { Answers } from './answers.js';
import {
  checkAnswer,
  checkForm,
  noteAnswer,
  noteForm,
  pasteBeside,
  withMark,
} from './by-hand-answers.js';
import { canSay, checkMeaning, withSaid, writeDecline } from './meaning-answers.js';
import { Refused, refuse } from './refused.js';
import {
  NOW,
  lineOf,
  mapped,
  nameOf,
  run,
  sameLetter,
  trailPage,
  type PersonWorld,
  type World,
} from './world.js';

interface Shown extends LetterName {
  readonly fingerprint: string;
}

const bucketOf = ({ status }: PersonWorld['requests'][number]): Bucket | 'unknown' =>
  status.kind === 'mapped' ? status.bucket : 'unknown';

const todayOf = ({ today }: PersonWorld): LettersToCheck['today'] =>
  today ?? { limit: 50, left: 50, isOneMoreUsed: false };

function whyNotSend(of: PersonWorld): WhyNotSend | undefined {
  const { mailbox, person, sending } = of;
  if (person.mayDo !== 'everything') return 'only-the-owner';
  if (of.whyNotSend !== undefined) return of.whyNotSend;
  if (!person.hasConsent) return 'no-consent';
  if (sending.state === 'ended' && sending.open.length > 0) return 'open-question';
  if (sending.state === 'ended' && sending.toTell.length > 0) return 'still-telling';
  if (of.runs.some(({ kind, state }) => kind === 'act' && isOpen(state))) return 'still-telling';
  if (mailbox.state === 'none') return of.sendsByHand ? 'sends-by-hand' : 'no-mailbox';
  if (mailbox.test.state !== 'passed') return 'mailbox-not-ready';
  if (of.folderBehind === true) return 'folder-behind';
  return foundNotChosen(of) ? 'not-chosen' : undefined;
}

/** What the look is called that reminders wait for. */
const FAILED_LOOK = 'look-that-failed';

const openLook = ({ runs }: PersonWorld): RunAnswer | undefined =>
  runs.find(({ kind, state }) => kind === 'read_replies' && isOpen(state));

/** The request, after somebody has read this reply to it. */
function withRead(request: RequestAnswer, replyId: string): RequestAnswer {
  const timeline = request.timeline.map((entry) =>
    entry.kind === 'reply' && entry.reply.id === replyId
      ? { ...entry, reply: { ...entry.reply, isRead: true, waitsToBeRead: false } }
      : entry,
  );
  const damagedToRead = request.damagedToRead.filter((id) => id !== replyId);
  const waits =
    request.toDo === 'reply-damaged'
      ? damagedToRead.length > 0
      : timeline.some((entry) => entry.kind === 'reply' && entry.reply.waitsToBeRead);
  const isOver =
    !waits && (request.toDo === 'read-reply' || request.toDo === 'reply-damaged')
      ? { toDo: undefined, status: mapped('waiting_on_broker', 'Sent and waiting') }
      : {};
  return { ...request, ...isOver, timeline, damagedToRead };
}

const isOpen = (state: RunAnswer['state']): boolean => state === 'queued' || state === 'running';

const foundNotChosen = ({ notChosen = [], sending }: PersonWorld): boolean =>
  notChosen.length > 0 && sending.state === 'ended' && sending.stopped?.why === 'not-chosen';

/** Another one after each change, as the fingerprints of the real server. */
const consentOf = ({ consents, person }: PersonWorld): string | undefined =>
  person.hasConsent && person.mayDo === 'everything'
    ? `consent-${String(consents.length)}`
    : undefined;
const mailboxOf = ({ mailbox: { settings }, person }: PersonWorld): string | undefined =>
  settings !== undefined && person.mayDo === 'everything'
    ? `mailbox-${settings.username}`
    : undefined;

const isAmong = (letters: readonly LetterName[] | undefined, letter: LetterName): boolean =>
  letters?.some((one) => sameLetter(one, letter)) ?? false;

/** Starts something, which is done at once. */
function start(world: World, of: PersonWorld, kind: RunAnswer['kind']): RunAnswer {
  const started = run(world.newId('run'), kind);
  of.runs = [started, ...of.runs];
  return started;
}

/** Starts something that can fail and can take long. Only when it is over, what it did or did not do is there. */
function work(
  world: World,
  of: PersonWorld,
  kind: RunAnswer['kind'],
  { done, failed }: { readonly done: () => void; readonly failed: () => void },
): RunAnswer {
  const begun: RunAnswer = { ...run(world.newId('run'), kind), state: 'running' };
  of.runs = [begun, ...of.runs];
  const finish = (): RunAnswer => {
    const isDone = of.cannotAct !== true;
    (isDone ? done : failed)();
    const over: RunAnswer = {
      ...begun,
      ...(isDone ? { state: 'done' } : { state: 'failed', ...of.actEnds }),
    };
    of.runs = of.runs.map((one) => (one.id === begun.id ? over : one));
    return over;
  };
  if (of.takesLong !== true) return finish();
  const others = of.finishWork;
  of.finishWork = () => {
    others?.();
    finish();
    of.finishWork = undefined;
  };
  return begun;
}

/** Those of the waiting letters that were on the screen, exactly as they were there. */
function shownLetters(of: PersonWorld, shown: readonly Shown[]): PersonWorld['letters'] {
  const letters = of.letters.filter((letter) =>
    shown.some((one) => sameLetter(one, letter) && one.fingerprint === letter.fingerprint),
  );
  if (letters.length !== shown.length) throw refuse('letters-changed');
  return letters;
}

function takeOut(of: PersonWorld, letters: readonly LetterName[]): void {
  of.letters = of.letters.filter((one) => !isAmong(letters, one));
  of.listVersion += 1;
}

const DAY_IN_MS = 24 * 60 * 60 * 1000;
/** How long the removal tool waits before a reminder. */
const WAIT_DAYS = 30;
type ShownRequest = PersonWorld['requests'][number];

/** What the page of a request says after a choice about its reminder or its answer, as on the real server. */
function withoutReminder(one: ShownRequest, isOwner: boolean): ShownRequest {
  const { reminderKeptBack: why, said, sentAt } = one;
  // Whatever else is so, somebody has to read it first.
  if (one.toDo === 'read-reply') return one;
  const [letter] = one.waiting;
  if (letter !== undefined) {
    const label = letter.kind === 'answer' ? 'Answer drafted' : 'Reminder drafted';
    return { ...one, status: mapped('needs_you', label), toDo: 'check-letter', next: undefined };
  }
  const dueAt =
    sentAt === undefined ? undefined : new Date(Date.parse(sentAt) + WAIT_DAYS * DAY_IN_MS);
  const now = new Date(NOW);
  const status = mapStatus({
    ...{ upstreamState: 'sent', hasFormSheet: false, ownPhoneCompany: false, byHandOnly: false },
    ...{ answer: 'not_sent', reminderAfterDays: WAIT_DAYS, regulator: 'the Example Commissioner' },
    said: said && {
      meaning: said.meaning,
      who: said.by.is === 'you' ? 'You' : (said.by.name ?? 'Somebody'),
    },
    ...(why === undefined
      ? { reminder: 'not_written', dueAt, now }
      : { reminder: 'kept_back', keptBackBecause: why, isOwner, dueAt, now }),
  });
  const canComplain = bucketOf({ ...one, status }) === 'needs_escalation';
  const complainAt = dueAt && new Date(dueAt.getTime() + DAYS_AFTER_REMINDER * DAY_IN_MS);
  const isToCome = why === undefined && dueAt !== undefined && now <= dueAt;
  const next = isToCome
    ? ({ what: 'reminder', at: dueAt.toISOString() } as const)
    : complainAt && ({ what: 'complain', at: complainAt.toISOString() } as const);
  const isPutAway = one.complaintPutAway === true;
  return {
    ...one,
    status,
    toDo: canComplain && !isPutAway ? 'complain' : undefined,
    next: bucketOf({ ...one, status }) === 'waiting_on_broker' ? next : undefined,
  };
}

/** As the real server, which writes no reminder to a company again after somebody set one aside. */
export function keepRemindersBack(
  of: PersonWorld,
  letters: readonly LetterName[],
  why: KeptBackReason = 'left-out',
): void {
  const refs = letters.filter(({ followUp }) => followUp === 'reminder').map(({ ref }) => ref);
  of.requests = of.requests.map((one) =>
    !refs.includes(one.ref)
      ? one
      : withoutReminder(
          {
            ...one,
            waiting: [],
            reminderKeptBack: why,
            // Where nobody can tell whether the person did it, the history does not say that they did.
            timeline:
              why === 'left-out'
                ? [...one.timeline, { kind: 'reminder-left-out', at: NOW }]
                : one.timeline,
          },
          true,
        ),
  );
}

function notDone(
  of: PersonWorld,
  letters: readonly LetterName[],
  didNotWork: 'set-aside' | 'mark-sent',
): void {
  // That somebody sent it needs an answer before it goes, so that stays.
  const now = (waiting: PersonWorld['letters']) =>
    waiting.map((one) =>
      isAmong(letters, one) && one.didNotWork !== 'mark-sent' ? { ...one, didNotWork } : one,
    );
  of.letters = now(of.letters);
  of.requests = of.requests.map((one) => ({ ...one, waiting: now(one.waiting) }));
  of.listVersion += 1;
}

/** The most urgent first. What needs nobody, but can be done, comes last. */
const URGENCY: readonly (WhatToDo | undefined)[] = [
  'check-letter',
  'details',
  'read-reply',
  'answer-missing',
  'fill-in-form',
  'send-by-hand',
  'reply-damaged',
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
  | 'putComplaintAway'
  | 'letReminderGo'
  | 'runs'
  | 'personTrail'
  | 'letters'
  | 'sendLetters'
  | 'sending'
  | 'sayWhatWent'
  | 'sayWhichWent'
  | 'sayWhatCounts'
  | 'setAsideLetters'
  | 'markLetterSent'
  | 'takeOutNotChosen'
  | 'sentLetters'
  | 'replies'
  | 'lookForReplies'
  | 'reply'
  | 'lookedMyself'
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
    const saidIn = (bucket: Bucket) =>
      of.requests.filter(
        // With `details` the company is asked on, as on the real server.
        ({ said, ...one }) =>
          said !== undefined && said.meaning !== 'details' && bucketOf(one) === bucket,
      ).length;
    const lines = of.requests.map(lineOf);
    const counted = of.requests.filter(
      (request) => request.countedAsSent === true && bucketOf(request) === 'waiting_on_broker',
    ).length;
    return {
      readAt: of.requests.length === 0 ? undefined : NOW,
      counts: {
        needs_you: count('needs_you'),
        waiting_on_broker: count('waiting_on_broker'),
        they_say_resolved: count('they_say_resolved'),
        needs_escalation: count('needs_escalation'),
        closed: count('closed'),
      },
      saidHere: {
        they_say_resolved: saidIn('they_say_resolved'),
        needs_escalation: saidIn('needs_escalation'),
      },
      ...(counted === 0 ? {} : { waitingForCounted: counted }),
      unknown: count('unknown'),
      toDo: lines.filter(({ toDo }) => toDo !== undefined).sort((a, b) => urgency(a) - urgency(b)),
      next: lines
        .filter(({ next }) => next !== undefined)
        .sort((a, b) => (a.next?.at ?? '').localeCompare(b.next?.at ?? '')),
      running: openLook(of),
      stuck:
        of.person.details === undefined
          ? 'no-details'
          : !of.person.hasConsent
            ? 'no-consent'
            : undefined,
      hold: undefined,
      damaged: 0,
      damagedReplies: 0,
      canFindReplies:
        of.mailbox.state !== 'none' && of.requests.some(({ sentAt }) => sentAt !== undefined),
      sendsByHand: of.mailbox.state === 'none' && of.sendsByHand,
      isHistoryLarge: false,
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
    return {
      requests,
      total: of.requests.length,
      damaged: of.work?.damaged ?? 0,
      damagedReplies: of.work?.damagedReplies ?? 0,
      readAt: NOW,
    };
  },

  request: ({ of, asks: { params } }) => {
    const shown = found(of.requests.find(({ ref }) => ref === params.ref));
    return shown.reminderKeptBack === undefined && shown.said === undefined
      ? shown
      : withoutReminder(shown, of.person.mayDo === 'everything');
  },

  putComplaintAway: ({ of, asks: { params, body } }) => {
    const shown = found(of.requests.find(({ ref }) => ref === params.ref));
    const { complaintPutAway, ...rest } = shown;
    if (complaintPutAway !== true && shown.toDo !== 'complain') {
      if (body.isPutAway) throw refuse('changed-since');
      return;
    }
    const now: PersonWorld['requests'][number] = body.isPutAway
      ? { ...rest, toDo: undefined, complaintPutAway: true }
      : { ...rest, toDo: 'complain' };
    of.requests = of.requests.map((one) => (one === shown ? now : one));
  },

  letReminderGo: ({ of, asks: { params } }) => {
    if (of.person.mayDo !== 'everything') throw refuse('only-the-owner', 403);
    const shown = found(of.requests.find(({ ref }) => ref === params.ref));
    const { reminderKeptBack, ...rest } = shown;
    if (reminderKeptBack === undefined) return {};
    if (reminderKeptBack === 'said') return { stillKeptBack: reminderKeptBack };
    const timeline = rest.timeline.filter(({ kind }) => kind !== 'reminder-left-out');
    const now = withoutReminder({ ...rest, timeline }, true);
    of.requests = of.requests.map((one) => (one === shown ? now : one));
    return shown.said === undefined ? {} : { stillKeptBack: 'said' };
  },

  runs: ({ of }) => ({ runs: of.runs }),

  personTrail: ({ world, of, asks: { query } }) => trailPage(world, of.trail, query?.after),

  letters: ({ of }) => ({
    listVersion: String(of.listVersion),
    detailsVersion: of.person.detailsVersion,
    letters: of.letters,
    hasLetters: of.person.hasLetters,
    consent: consentOf(of),
    mailbox: mailboxOf(of),
    ...(of.person.mayDo === 'view' ? {} : { hasMailbox: of.mailbox.state !== 'none' }),
    today: todayOf(of),
    whyNotSend: whyNotSend(of),
    remindersWait: of.remindersWait === true,
    failedLook: of.remindersWait === true && openLook(of) === undefined ? FAILED_LOOK : undefined,
    damaged: of.damagedLetters ?? 0,
  }),

  sendLetters: ({ world, of, asks: { body } }) => {
    // A second press starts nothing.
    if (of.sending.state === 'running') return { ...of.sending, startedBefore: true };
    const why = whyNotSend(of);
    if (why === 'only-the-owner') throw refuse(why, 403);
    if (why === 'no-consent') throw refuse(why);
    const named = [...body.letters, ...body.setAside];
    const list = of.letters.filter(({ byHandOnly }) => !byHandOnly);
    const isSame =
      body.listVersion === String(of.listVersion) &&
      body.basedOn === of.person.detailsVersion &&
      body.consent === consentOf(of) &&
      body.mailbox === mailboxOf(of) &&
      shownLetters(of, named).every(({ byHandOnly }) => !byHandOnly) &&
      shownLetters(of, body.setAside).every(({ goesAgain }) => goesAgain === undefined) &&
      named.length === list.length;
    if (!isSame) throw refuse('letters-changed');
    if (why === 'mailbox-not-ready' || why === 'open-question' || why === 'still-telling')
      throw refuse(why);
    if (body.letters.length === 0) throw refuse('nothing-to-send');
    const isReminder = ({ kind }: (typeof list)[number]) =>
      kind === 'reminder' || kind === 'final-notice';
    const reminders = list.filter(isReminder);
    if (of.remindersWait && body.letters.some((one) => reminders.some((it) => sameLetter(one, it))))
      throw refuse('look-failed');
    const again = list.filter((letter) => {
      const asked = body.letters.find((one) => sameLetter(one, letter));
      return asked?.mayArriveTwice !== true && asked && isAmong(of.mayArriveTwice, letter);
    });
    if (again.length > 0) {
      const details = { letters: again.map(nameOf) };
      throw new Refused(409, { refusal: { reason: 'may-arrive-twice', details } });
    }
    const isIn = (names: readonly LetterName[]) =>
      list.filter((letter) => names.some((one) => sameLetter(one, letter))).map(nameOf);
    // The removal tool leaves those without a checked way where they are.
    const stays = list.filter(({ notCovered }) => notCovered === true);
    const approved = isIn(body.letters).filter((one) => !isAmong(stays, one));
    const setAside = isIn(body.setAside);
    // The day has a limit. Answers and reminders go first, as the real server has it.
    const { firstLetters, followUpsHeldBack } = mayGoToday(
      todayOf(of),
      approved.map((one) => ({ ...one, byHandOnly: false })),
    );
    const isFirst = ({ followUp }: LetterName) => followUp === undefined;
    const went = [
      ...(followUpsHeldBack > 0 ? [] : approved.filter((one) => !isFirst(one))),
      ...approved.filter(isFirst).slice(0, firstLetters),
    ];
    const later = approved.length - went.length;
    const held = later === 0 ? {} : { forAnotherDay: later };
    const noTurn = later === 0 ? {} : { hadNoTurn: later };
    if (of.folderBehind === true) {
      ended.set(of, { went: [], setAside: [], stopped: FOLDER_BEHIND });
    } else if (approved.some((letter) => isAmong(of.notChosen, letter))) {
      ended.set(of, { went: [], setAside: [], stopped: NOT_CHOSEN });
    } else if (of.sendEnds !== undefined) {
      const those = list
        .filter((one) => isAmong(approved, one))
        .map((one) => ({ ...nameOf(one), fingerprint: one.fingerprint }));
      keepRemindersBack(of, setAside);
      const result = { went: [], setAside, stopped: undefined, ...of.sendEnds(those) };
      const gone = [...result.went, ...result.setAside, ...(result.notDelivered ?? [])];
      of.sent = [...list.filter((one) => isAmong(result.went, one)).map(sentLine), ...of.sent];
      takeOut(of, gone);
      const whole = { ...result, ...openOf(result, list, todayOf(of).left) };
      ended.set(of, result.stopped === undefined ? { ...whole, ...noTurn } : whole);
    } else {
      keepRemindersBack(of, setAside);
      of.sent = [...list.filter((one) => isAmong(went, one)).map(sentLine), ...of.sent];
      takeOut(of, [...went, ...setAside]);
      ended.set(of, { went, setAside, stopped: undefined, ...noTurn });
    }
    if (of.sendEnds === undefined && of.folderBehind !== true) {
      const today = todayOf(of);
      of.today = { ...today, left: Math.max(0, today.left - went.length) };
    }
    of.sending = { state: 'running', id: world.newId('send'), went: [], of: went.length, ...held };
    return of.sending;
  },

  sending: ({ of }) => {
    const result = ended.get(of);
    // It takes until somebody asks how it went.
    if (of.sending.state === 'running' && result !== undefined) {
      of.sending = {
        state: 'ended',
        id: of.sending.id,
        beganAt: NOW,
        at: NOW,
        notDelivered: [],
        doubtful: [],
        refused: [],
        refusedWhenAsked: [],
        stillWait: of.letters
          .filter(({ byHandOnly, notCovered }) => !byHandOnly && notCovered !== true)
          .map(nameOf),
        open: [],
        toTell: [],
        canCloseAnyway: false,
        mayHaveGone: 'none',
        saidToHaveGone: [],
        of: of.sending.of + (of.sending.forAnotherDay ?? 0),
        ...result,
      };
      of.canHaveGone = result.openAtMost;
      of.answers = [];
    } else if (of.sending.state === 'ended' && of.sending.toTell.length > 0) {
      const { toTell, went } = of.sending;
      if (of.cannotBeTold === true) of.sending = { ...of.sending, canCloseAnyway: true };
      else {
        takeOut(of, toTell);
        of.sending = {
          ...of.sending,
          went: [...went, ...toTell],
          saidToHaveGone: answersAbout(of, [...went, ...toTell]),
          toTell: [],
        };
      }
    }
    return onlyWaiting(of);
  },

  sayWhatWent: ({ world, of, asks: { body } }) => {
    const { said, sendId } = body;
    if (of.sending.state !== 'ended' || of.sending.id !== sendId) throw refuse('letters-changed');
    unlessUnreadable(of, body.letters);
    const { open, stillWait, toTell } = of.sending;
    const isNamed = (letter: LetterName) => isAmong(body.letters, letter);
    // Said once more about one that the removal tool still has to be told of, it is only tried again.
    if ((said === 'went' || said === 'count-as-sent') && toTell.some(isNamed)) {
      start(world, of, 'act');
      note(of, toTell.filter(isNamed), said);
      of.sending = { ...of.sending, toTell: answersAbout(of, toTell), canCloseAnyway: false };
      return of.sending;
    }
    const about = said === 'close-anyway' ? toTell.filter(isNamed) : open.filter(isNamed);
    const isAnswer =
      !(said === 'send-again' || said === 'count-as-sent') ||
      about.every((letter) => 'said' in letter && letter.said === 'cannot-tell');
    if (about.length !== body.letters.length || about.length === 0 || !isAnswer)
      throw refuse('letters-changed');
    if (said === 'close-anyway' && !of.sending.canCloseAnyway) throw refuse('still-telling');
    const names = about.map(nameOf);
    const others = open.filter((letter) => !isNamed(letter));
    switch (said) {
      case 'cannot-tell':
        of.sending = {
          ...of.sending,
          open: open.map((letter) => (isNamed(letter) ? { ...letter, said } : letter)),
        };
        break;
      case 'went':
      case 'count-as-sent':
        start(world, of, 'act');
        note(of, names, said);
        of.sending = {
          ...of.sending,
          open: others,
          toTell: answersAbout(of, [...toTell, ...names]),
        };
        break;
      case 'did-not-go':
      case 'send-again':
        of.sending = { ...of.sending, open: others, stillWait: [...stillWait, ...names] };
        break;
      case 'close-anyway':
        of.mayArriveTwice = [...(of.mayArriveTwice ?? []), ...names];
        note(of, names, said);
        of.sending = {
          ...of.sending,
          went: [...of.sending.went, ...names],
          saidToHaveGone: answersAbout(of, [...of.sending.went, ...names]),
          toTell: toTell.filter((letter) => !isNamed(letter)),
          canCloseAnyway: toTell.length > names.length,
        };
    }
    return withAtMost(of);
  },

  sayWhichWent: ({ world, of, asks: { body } }) => {
    const { cannotTell, didNotGo, sendId, went } = body;
    if (of.sending.state !== 'ended' || of.sending.id !== sendId) throw refuse('letters-changed');
    const { open, stillWait, toTell } = of.sending;
    const named = [...went, ...didNotGo, ...cannotTell];
    unlessUnreadable(of, named);
    const asked = open.filter((letter) => letter.said === 'nothing' && isAmong(named, letter));
    // Each of them once, and nobody has said anything about any of them.
    if (named.length === 0 || asked.length !== named.length) throw refuse('letters-changed');
    const those = (names: readonly LetterName[]) =>
      asked.filter((letter) => isAmong(names, letter)).map(nameOf);
    if (went.length > 0) start(world, of, 'act');
    note(of, those(went), 'went');
    const left = open
      .filter((letter) => !isAmong([...went, ...didNotGo], letter))
      .map((letter) =>
        isAmong(cannotTell, letter) ? { ...letter, said: 'cannot-tell' as const } : letter,
      );
    of.sending = {
      ...of.sending,
      open: left,
      toTell: answersAbout(of, [...toTell, ...those(went)]),
      stillWait: [...stillWait, ...those(didNotGo)],
    };
    return withAtMost(of);
  },

  sayWhatCounts: ({ world, of, asks: { body } }) => {
    const { countAsSent, sendAgain, sendId } = body;
    if (of.sending.state !== 'ended' || of.sending.id !== sendId) throw refuse('letters-changed');
    const { open, stillWait, toTell } = of.sending;
    const named = [...sendAgain, ...countAsSent];
    unlessUnreadable(of, named);
    const asked = open.filter((letter) => letter.said === 'cannot-tell' && isAmong(named, letter));
    // Each of them once, and somebody has said of each that they cannot tell.
    if (named.length === 0 || asked.length !== named.length) throw refuse('letters-changed');
    const those = (names: readonly LetterName[]) =>
      asked.filter((letter) => isAmong(names, letter)).map(nameOf);
    if (countAsSent.length > 0) start(world, of, 'act');
    note(of, those(countAsSent), 'count-as-sent');
    of.sending = {
      ...of.sending,
      open: open.filter((letter) => !isAmong(named, letter)),
      toTell: answersAbout(of, [...toTell, ...those(countAsSent)]),
      stillWait: [...stillWait, ...those(sendAgain)],
    };
    return withAtMost(of);
  },

  setAsideLetters: ({ world, of, asks: { body } }) => {
    const letters = shownLetters(of, body.letters);
    if (letters.some(({ goesAgain }) => goesAgain !== undefined)) throw refuse('letters-changed');
    return work(world, of, 'act', {
      done: () => {
        keepRemindersBack(of, letters);
        takeOut(of, letters);
      },
      failed: () => {
        notDone(of, letters, 'set-aside');
      },
    });
  },

  markLetterSent: ({ world, of, asks: { body } }) => {
    const [letter] = shownLetters(of, [body]);
    if (letter === undefined) throw refuse('letters-changed');
    return work(world, of, 'act', {
      done: () => {
        takeOut(of, [body]);
        of.sent = [{ ...sentLine(letter), how: 'not-by-the-app', to: undefined }, ...of.sent];
      },
      failed: () => {
        notDone(of, [letter], 'mark-sent');
        of.mayArriveTwice = [...(of.mayArriveTwice ?? []), nameOf(letter)];
      },
    });
  },

  takeOutNotChosen: ({ world, of }) =>
    work(world, of, 'prepare', {
      done: () => {
        takeOut(of, of.notChosen ?? []);
        of.notChosen = [];
        of.folderBehind = false;
      },
      failed: () => undefined,
    }),

  sentLetters: ({ of, asks: { query } }) => ({
    sent: of.sent.filter(({ company }) => contains(company, query?.search)),
    total: of.sent.length,
    damaged: 0,
  }),

  replies: ({ of, asks: { query } }) => ({
    replies: of.replies
      .filter(({ waitsToBeRead }) => query?.show !== 'to-read' || waitsToBeRead)
      .map(({ content: _, answerToSendByHand: __, ...line }) => line),
    damagedReplies: 0,
    look: of.runs.find(({ kind }) => kind === 'read_replies'),
    unclearMail: {
      count: 1,
      subjects: ['A made-up newsletter'],
      ...of.unclearMail,
      ...(of.person.mayDo === 'everything' ? {} : { subjects: undefined }),
    },
    choiceIsDamaged: of.choiceIsDamaged === true,
  }),

  lookForReplies: ({ world, of }) => {
    const already = openLook(of);
    if (already !== undefined) return already;
    const begun = { ...run(world.newId('run'), 'read_replies'), state: 'running' } as const;
    of.runs = [{ ...begun, outcome: undefined }, ...of.runs];
    const finish = (): RunAnswer => {
      const end = of.lookEnds ?? { state: 'done', outcome: 'There is no new reply.' };
      const over = { ...begun, ...end };
      of.runs = of.runs.map((one) => (one.id === begun.id ? over : one));
      of.remindersWait = over.state === 'failed';
      of.finishWork = undefined;
      return over;
    };
    if (of.takesLong !== true) return finish();
    of.finishWork = finish;
    return begun;
  },

  lookedMyself: ({ of, asks: { body } }) => {
    if (body.look !== FAILED_LOOK) throw refuse('another-look');
    of.remindersWait = false;
    return undefined;
  },

  reply: ({ of, asks: { params } }) => {
    const reply = withMark(found(of.replies.find(({ id }) => id === params.replyId)));
    const canSayMeaning = canSay(of, reply);
    return canSayMeaning === undefined ? reply : { ...reply, canSayMeaning };
  },

  markReplyRead: ({ of, asks: { params } }) => {
    const isDamaged = of.requests.some(({ damagedToRead }) =>
      damagedToRead.includes(params.replyId),
    );
    if (!isDamaged) found(of.replies.find(({ id }) => id === params.replyId));
    const read = { isRead: true, waitsToBeRead: false } as const;
    of.replies = of.replies.map((one) => (one.id === params.replyId ? { ...one, ...read } : one));
    of.requests = of.requests.map((request) => withRead(request, params.replyId));
    // As the real server, which has noted it by then.
    if (isDamaged) throw refuse('unreadable');
    return undefined;
  },

  sayWhatReplyMeans: ({ world, of, asks: { params, body } }) => {
    const { replyId } = params;
    const reply = found(of.replies.find(({ id }) => id === replyId));
    const { said, request, out, writes, noAnswerBecause } = checkMeaning(of, reply, body);
    const standsNow = (change: (one: ShownRequest) => ShownRequest) => {
      of.requests = of.requests.map((one) =>
        one.ref === request.ref ? withoutReminder(change(one), true) : one,
      );
    };
    of.replies = of.replies.map((one) =>
      one.id === replyId ? { ...one, said, isRead: true, waitsToBeRead: false } : one,
    );
    standsNow((one) => withSaid(one, replyId, said));
    const because = noAnswerBecause === undefined ? {} : { noAnswerBecause };
    if (!writes && out.length === 0) return { said, ...because };
    const run = work(world, of, 'act', {
      done: () => {
        if (writes) writeDecline(of, request);
        else takeOut(of, out);
        standsNow((one) =>
          writes ? one : { ...one, waiting: one.waiting.filter((each) => !isAmong(out, each)) },
        );
      },
      failed: () => {
        if (!writes) notDone(of, out, 'set-aside');
      },
    });
    return { said, run };
  },

  pasteReplyText: ({ of, asks: { params, body } }) =>
    pasteBeside(of, params.replyId, body.text, body.insteadOf),

  addReply: ({ world, of, asks: { params, body } }) => {
    const given = { ref: params.ref, text: body.text, sentMyself: body.sentMyself };
    checkAnswer(of, given);
    return work(world, of, 'act', {
      done: () => {
        noteAnswer(world, of, given);
      },
      failed: () => undefined,
    });
  },

  sayFormSubmitted: ({ world, of, asks: { params, body } }) => {
    checkForm(of, params.ref, 'submitted', body.fingerprint);
    return work(world, of, 'act', {
      done: () => {
        noteForm(of, params.ref, 'submitted');
      },
      failed: () => undefined,
    });
  },

  reportForm: ({ world, of, asks: { params, body } }) => {
    checkForm(of, params.ref, body.problem, body.fingerprint);
    return work(world, of, 'act', {
      done: () => {
        noteForm(of, params.ref, body.problem);
      },
      failed: () => undefined,
    });
  },
};

function note(
  of: PersonWorld,
  letters: readonly NamedLetter[],
  said: SaidToHaveGone['said'],
): void {
  const others = (of.answers ?? []).filter((one) => !isAmong(letters, one));
  of.answers = [...others, ...letters.map((letter) => ({ ...nameOf(letter), said }))];
}
const answersAbout = (
  { answers = [] }: PersonWorld,
  letters: readonly LetterName[],
): readonly SaidToHaveGone[] => answers.filter((one) => isAmong(letters, one));

/**
 * Those of which nobody knows, with what helps to find them, and how many can have gone: every answer and
 * reminder, and as many first letters as the day had room for.
 */
function openOf(
  result: Partial<SendingEnded>,
  letters: PersonWorld['letters'],
  roomForFirst: number,
): Pick<SendingEnded, 'open' | 'openAtMost'> | undefined {
  const { mayHaveGone, open = [], went = [] } = result;
  if (open.length === 0) return undefined;
  const isFirst = ({ followUp }: LetterName) => followUp === undefined;
  const first = open.filter(isFirst).length;
  const firstLeft = Math.max(0, roomForFirst - went.filter(isFirst).length);
  return {
    openAtMost: mayHaveGone === 'one' ? 1 : open.length - first + Math.min(first, firstLeft),
    ...result,
    open: open.map((one) => {
      const its = letters.find((letter) => sameLetter(letter, one));
      return its === undefined ? one : { ...one, to: its.to, subject: its.subject };
    }),
  };
}

/** The last send as the page gets it, with how many can have gone at most of those with each question. */
function withAtMost(of: PersonWorld): SendingEnded {
  if (of.sending.state !== 'ended') throw new Error('It has not ended');
  const { openAtMost: _, unsureAtMost: __, ...rest } = of.sending;
  const { canHaveGone } = of;
  const atMost = (said: SendingEnded['open'][number]['said']) => {
    const count = rest.open.filter((letter) => letter.said === said).length;
    return canHaveGone === undefined || count === 0 ? undefined : Math.min(canHaveGone, count);
  };
  const [openAtMost, unsureAtMost] = [atMost('nothing'), atMost('cannot-tell')];
  of.sending = {
    ...rest,
    ...(openAtMost === undefined ? {} : { openAtMost }),
    ...(unsureAtMost === undefined ? {} : { unsureAtMost }),
  };
  return of.sending;
}

/** Any of these may have gone for certain while nobody can read the folder, so no answer counts. */
function unlessUnreadable(
  { folderUnreadable, sending }: PersonWorld,
  letters: readonly LetterName[],
): void {
  const open = sending.state === 'ended' ? sending.open : [];
  if (folderUnreadable === true && letters.some((letter) => isAmong(open, letter))) {
    throw refuse('folder-unreadable');
  }
}

/** The last send, without the letters that somebody has taken out since. */
function onlyWaiting({ folderUnreadable, letters, sending }: PersonWorld): PersonWorld['sending'] {
  if (sending.state !== 'ended') return sending;
  if (folderUnreadable === true && sending.open.length > 0) {
    const { openAtMost: _, unsureAtMost: __, ...known } = sending;
    return { ...known, folderUnreadable };
  }
  const { hadNoTurn = 0, refused, refusedWhenAsked, stillWait, ...rest } = sending;
  const waits = (one: LetterName) => isAmong(letters, one);
  const noTurn = Math.min(hadNoTurn, stillWait.filter(waits).length);
  return {
    ...rest,
    refused: refused.filter(waits),
    refusedWhenAsked: refusedWhenAsked.filter(waits),
    stillWait: stillWait.filter(waits),
    ...(noTurn === 0 ? {} : { hadNoTurn: noTurn }),
  };
}

const FOLDER_BEHIND = {
  why: 'folder-behind',
  problemCode: undefined,
  letter: undefined,
} as const;
const NOT_CHOSEN = { why: 'not-chosen', problemCode: undefined, letter: undefined } as const;

const sentLine = (letter: PersonWorld['letters'][number]): SentLine => {
  const { subject, text, to } = letter;
  return { ...nameOf(letter), at: NOW, how: 'mail', to, subject, text };
};

/** What a send that is on will have done. */
const ended = new WeakMap<
  PersonWorld,
  Partial<SendingEnded> & Pick<SendingEnded, 'went' | 'setAside' | 'stopped'>
>();
