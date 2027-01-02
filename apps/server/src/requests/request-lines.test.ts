import {
  NOTHING_KEPT_BACK,
  asReplyId,
  asRequestRef,
  type ReplyDamage,
  type ReplySummary,
  type RequestSummary,
  type WaitingNote,
  type WhatToDo,
} from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import {
  complaintOf,
  filtered,
  lineOf,
  linesOf,
  sorted,
  summaryOf,
  type LineContext,
} from './request-lines.js';

const NOW = new Date('2026-12-31T08:00:00.000Z');
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);
const context: LineContext = {
  who: () => ({ is: 'somebody' }),
  now: NOW,
  regulatorOf: (law) => (law === 'uk' ? 'the ICO' : null),
  autopilotSendsIt: false,
  keptBack: NOTHING_KEPT_BACK,
  isOwner: true,
  counted: new Map(),
};
const ref = asRequestRef('req-0000000a');
const PRINTS = { name: 'a', addresses: 'b', where: 'c', place: 'd', law: 'e' };

const request = (more: Partial<RequestSummary> = {}): RequestSummary => ({
  ref,
  brokerKey: 'example',
  brokerName: 'Example Data',
  ownPhoneCompany: false,
  state: 'sent',
  via: 'email',
  law: 'uk',
  sentAt: daysAgo(10),
  dueAt: daysAgo(-20),
  answer: 'not_sent',
  reminder: 'not_written',
  sendRefused: false,
  byHandOnly: false,
  ...more,
});
const note = (more: Partial<WaitingNote> = {}): WaitingNote => ({
  ref,
  kind: 'answer',
  byHandOnly: false,
  ...more,
});
const reply = (more: Partial<ReplySummary> = {}): ReplySummary => ({
  id: asReplyId('reply-1'),
  ref,
  receivedAt: daysAgo(3),
  kind: 'unclear',
  readAt: undefined,
  origin: 'mailbox',
  forOwnerOnly: false,
  content: 'kept',
  ...more,
});
const nothingAway = new Map<RequestSummary['ref'], string>();
const line = (
  more: Partial<RequestSummary>,
  waiting: readonly WaitingNote[] = [],
  replies: readonly ReplySummary[] = [],
) => lineOf(request(more), waiting, replies, context);

describe('[dashboard] what a request asks somebody to do', () => {
  const answered = { state: 'answered', answer: 'queued' } as const;
  it.each<[string, Partial<RequestSummary>, readonly WaitingNote[], string | undefined]>([
    [
      'a letter that is written',
      { state: 'draft' },
      [note({ kind: 'first-letter' })],
      'check-letter',
    ],
    ['a written letter that is damaged', { state: 'draft' }, [], 'check-letter'],
    ['an answer', answered, [note({ followUp: 'answer-wants_id' })], 'check-letter'],
    ['an answer with details', answered, [note({ followUp: 'answer-wants_details' })], 'details'],
    [
      'a letter by hand',
      { state: 'draft', byHandOnly: true },
      [note({ byHandOnly: true })],
      'send-by-hand',
    ],
    ['a reminder', { reminder: 'queued' }, [note({ kind: 'reminder' })], 'check-letter'],
    ['a reminder through a form', { reminder: 'queued', via: 'form' }, [], 'fill-in-form'],
    ['a form', { state: 'form', via: 'form' }, [], 'fill-in-form'],
    ['a form that is the first step', { state: 'draft', via: 'form' }, [], 'fill-in-form'],
    ['a form that failed', { state: 'form_blocked' }, [], 'fill-in-form'],
    ['a form that wants an identity document', { state: 'id_wall', via: 'form' }, [], 'identity'],
    ['a second refusal', { state: 'refused' }, [], 'complain'],
    [
      'the last letter after it',
      { state: 'refused' },
      [note({ kind: 'final-notice' })],
      'check-letter',
    ],
    ['no result after the reminder', { reminder: 'sent', remindedAt: daysAgo(15) }, [], 'complain'],
    ['an answer that did not go', { state: 'answered' }, [], 'answer-missing'],
    [
      'an answer that may not have gone',
      { state: 'answered', answer: 'unknown' },
      [],
      'answer-missing',
    ],
    ['a state that nobody knows', { state: 'made_up' }, [], 'look'],
    ['a letter that went', {}, [], undefined],
    ['a request that is done', { state: 'done' }, [], undefined],
    ['a letter that came back', { state: 'bounced' }, [], undefined],
  ])('is for %s', (_case, more, waiting, toDo) => {
    expect(line(more, waiting).toDo).toBe(toDo);
  });

  it.each(['sent', 'draft', 'done', 'refused', 'made_up'])(
    'is to read the reply first, whatever else there is: %s',
    (state) => {
      const waits = line({ state }, [note()], [reply({ kind: 'done' }), reply()]);
      expect(waits.toDo).toBe('read-reply');
      expect(waits.status).toEqual({ kind: 'mapped', bucket: 'needs_you', label: 'Reply to read' });
      expect(waits.next).toBeUndefined();
      // Once somebody has read it, the request says again how it is.
      const read = line({ state }, [note()], [reply({ readAt: NOW })]);
      expect(read).toEqual({ ...line({ state }, [note()]), answeredAt: read.answeredAt });
    },
  );
});

describe('[status-mapping] a request for which the removal tool writes nothing more', () => {
  const waitsFor = { details: { now: PRINTS, texts: [] } };
  it.each<[string, Partial<RequestSummary>, readonly WaitingNote[]]>([
    [
      'the form of a company that the person left out',
      { state: 'form', via: 'form', noLongerHandled: 'left-out' },
      [],
    ],
    [
      'a letter to one that is off the list',
      { noLongerHandled: 'off-the-list', state: 'draft' },
      [],
    ],
    [
      'a letter without a checked way',
      { state: 'draft', notCovered: true },
      [note({ kind: 'first-letter' })],
    ],
    [
      'an answer without a checked way',
      { state: 'answered', answer: 'queued', notCovered: true },
      [note({ followUp: 'answer-wants_id' })],
    ],
    [
      'a reminder without a checked way',
      { reminder: 'queued', notCovered: true },
      [note({ kind: 'reminder', followUp: 'reminder' })],
    ],
  ])('is closed and asks nobody for anything: %s', (_case, more, waiting) => {
    const its = lineOf(
      request({ ...waitsFor, ...more }),
      waiting,
      [],
      context,
      [],
      new Map(),
      true,
    );
    expect(its).toMatchObject({ status: { kind: 'mapped', bucket: 'closed' } });
    expect(its.toDo).toBeUndefined();
    expect(its.next).toBeUndefined();
    // What does not go needs no word about the details in it.
    expect(its).not.toHaveProperty('oldDetails');
  });

  it('offers the complaint, and not a letter to check that does not go', () => {
    const late = { reminder: 'queued', dueAt: new Date(0), notCovered: true } as const;
    const waits = [note({ kind: 'reminder', followUp: 'reminder' })];
    for (const more of [late, { ...late, state: 'refused' } as const]) {
      expect(line(more, waits)).toMatchObject({
        ...{ status: { bucket: 'needs_escalation' }, toDo: 'complain' },
      });
    }
  });

  it('still has a reply that somebody has to read', () => {
    const its = line({ state: 'sent', notCovered: true }, [], [reply()]);
    expect(its.toDo).toBe('read-reply');
  });

  it('asks somebody to check an answer that goes to a company that the person left out', () => {
    const its = line({ state: 'answered', answer: 'queued', noLongerHandled: 'left-out' }, [
      note({ followUp: 'answer-wants_id' }),
    ]);
    expect(its).toMatchObject({ toDo: 'check-letter', status: { bucket: 'needs_you' } });
  });
});

describe('[dashboard] a reply that cannot be read', () => {
  const damaged = [{ id: undefined }];
  const lineWith = (more: Partial<RequestSummary>, waiting: readonly WaitingNote[] = []) =>
    lineOf(request(more), waiting, [], context, damaged);

  it.each(['sent', 'done', 'bounced'])(
    'is the thing to do where there would be nothing else: %s',
    (state) => {
      const its = lineWith({ state });
      expect(its.toDo).toBe('reply-damaged');
      expect(its.status).toEqual({
        kind: 'mapped',
        bucket: 'needs_you',
        label: 'Reply cannot be read',
      });
      expect(its.next).toBeUndefined();
    },
  );

  it.each<[string, WhatToDo, Partial<RequestSummary>, readonly WaitingNote[]]>([
    ['a first letter', 'check-letter', { state: 'draft' }, [note({ kind: 'first-letter' })]],
    ['a final notice', 'check-letter', { state: 'refused' }, [note({ kind: 'final-notice' })]],
    [
      'an answer with details',
      'details',
      { state: 'answered', answer: 'queued' },
      [note({ followUp: 'answer-wants_details' })],
    ],
    [
      'a letter by hand',
      'send-by-hand',
      { state: 'draft', byHandOnly: true },
      [note({ byHandOnly: true })],
    ],
    ['a complaint', 'complain', { state: 'refused' }, []],
    [
      'a complaint after the reminder',
      'complain',
      { reminder: 'sent', remindedAt: daysAgo(15) },
      [],
    ],
    ['an identity question', 'identity', { state: 'id_wall', via: 'form' }, []],
    ['a form', 'fill-in-form', { state: 'form', via: 'form' }, []],
    ['an answer that did not go', 'answer-missing', { state: 'answered' }, []],
    ['a state that nobody knows', 'look', { state: 'made_up' }, []],
  ])('never hides %s, because nobody can repair it', (_case, toDo, more, waiting) => {
    expect(lineWith(more, waiting).toDo).toBe(toDo);
    expect(lineWith(more, waiting)).toEqual(line(more, waiting));
  });

  it('comes after a reply that can be read', () => {
    const other = lineOf(request(), [], [reply()], context, damaged);
    expect(other.toDo).toBe('read-reply');
  });

  it('asks for nothing when somebody has read it before', () => {
    expect(lineOf(request(), [], [], context, [{ id: undefined, isRead: true }])).toEqual(line({}));
  });

  it('belongs to its own request', () => {
    const lines = linesOf(
      {
        requests: [request(), request({ ref: asRequestRef('req-0000000b') })],
        putAway: nothingAway,
        isBehind: false,
        waiting: [],
        replies: [],
        damagedReplies: [
          { id: undefined, ref, place: 'reply.class' },
          { id: undefined, ref: undefined, place: 'reply.request_ref' },
        ],
      },
      context,
    );
    expect(lines.map(({ toDo }) => toDo)).toEqual(['reply-damaged', undefined]);
  });
});

describe('[dashboard] what comes next', () => {
  it('is the reminder on its day', () => {
    expect(line({}).next).toEqual({ what: 'reminder', at: daysAgo(-20).toISOString() });
    expect(line({ dueAt: undefined } as object).next).toBeUndefined();
  });

  it('is the day to complain once a reminder is overdue, where there is somebody to complain to', () => {
    const overdue = { dueAt: daysAgo(4) };
    expect(line(overdue).next).toEqual({ what: 'complain', at: daysAgo(-10).toISOString() });
    expect(line({ ...overdue, law: 'nowhere' }).next).toEqual({
      what: 'reminder',
      at: daysAgo(4).toISOString(),
    });
    expect(line({ dueAt: daysAgo(15) })).toMatchObject({ toDo: 'complain', next: undefined });
  });

  it('is the end of the days after the reminder, where there is somebody to complain to', () => {
    const reminded = { reminder: 'sent', remindedAt: daysAgo(4) } as const;
    expect(line(reminded).next).toEqual({ what: 'complain', at: daysAgo(-10).toISOString() });
    expect(line({ ...reminded, law: 'nowhere' }).next).toBeUndefined();
    expect(line({ ...reminded, remindedAt: daysAgo(15) }).next).toBeUndefined();
  });

  it('is the same after a reminder that never went, which is no reminder on any day', () => {
    const stuck = { reminder: 'never_went', remindedAt: daysAgo(4) } as const;
    expect(line(stuck).next).toEqual({ what: 'complain', at: daysAgo(-10).toISOString() });
    expect(line(stuck).remindedAt).toBeUndefined();
    expect(line({ ...stuck, law: 'nowhere' }).next).toBeUndefined();
    const over = line({ ...stuck, remindedAt: daysAgo(15) });
    expect(over).toMatchObject({ toDo: 'complain', status: { bucket: 'needs_escalation' } });
    expect(over.next).toBeUndefined();
  });

  it('is nothing for what waits for the person, or is over', () => {
    for (const state of ['draft', 'done', 'refused', 'bounced', 'made_up']) {
      expect(line({ state }).next, state).toBeUndefined();
    }
    expect(line({ reminder: 'none' }).next).toBeUndefined();
  });
});

describe('[dashboard] the times of a request', () => {
  it('are those of the letter, the newest reply and the reminder that went', () => {
    const replies = [reply({ readAt: NOW }), reply({ readAt: NOW, receivedAt: daysAgo(1) })];
    const gone = { reminder: 'sent', remindedAt: daysAgo(2) } as const;
    expect(line(gone, [], replies)).toMatchObject({
      sentAt: daysAgo(10).toISOString(),
      answeredAt: daysAgo(1).toISOString(),
      remindedAt: daysAgo(2).toISOString(),
    });
    // It has a time as soon as it is written.
    expect(line({ ...gone, reminder: 'queued' }).remindedAt).toBeUndefined();
    expect(line({}).answeredAt).toBeUndefined();
  });

  it('have the day of the reminder also when there is no further one', () => {
    const last = line({ reminder: 'no_further', remindedAt: daysAgo(2) });
    expect(last.remindedAt).toBe(daysAgo(2).toISOString());
    expect(last.next).toBeUndefined();
    expect(line({ reminder: 'none', remindedAt: daysAgo(2) }).remindedAt).toBeUndefined();
  });
});

describe('[dashboard] what brings a complaint back that was put away', () => {
  const read = (id: string) => reply({ id: asReplyId(id), readAt: daysAgo(1) });
  const broken = (id?: string) => ({
    ...{ id: id === undefined ? undefined : asReplyId(id), ref, place: 'reply.class' },
    isRead: true as const,
  });
  const refused = request({ state: 'refused' });
  type Replies = readonly [read?: readonly ReplySummary[], damaged?: readonly ReplyDamage[]];
  const isAway = ([before = [], brokenBefore = []]: Replies, [now = [], broken = []]: Replies) => {
    const putAway = new Map([[ref, complaintOf(refused, before, brokenBefore)]]);
    return lineOf(refused, [], now, context, broken, putAway).complaintPutAway === true;
  };
  const two = [read('1'), read('2')];

  it.each<[string, Replies, Replies, boolean]>([
    ['nothing new', [two], [[...two].reverse()], true],
    ['another one', [two], [[...two, read('3')]], false],
    ['one that was deleted', [two], [[read('2')]], true],
    ['one that came after another was deleted', [two], [[read('2'), read('3')]], false],
    ['one that is damaged now', [two], [[read('1')], [broken('2')]], true],
    ['one that is damaged now, also its id', [two], [[read('1')], [broken()]], true],
    ['one that can be read again', [[read('1')], [broken('2')]], [two], true],
    ['another one that is damaged', [two], [two, [broken('3')]], false],
    ['another one that is damaged, also its id', [two], [two, [broken()]], false],
  ])('%s', (_case, before, now, expected) => {
    expect(isAway(before, now)).toBe(expected);
  });
});

describe('[dashboard] the list of requests', () => {
  const named = (digit: string, brokerName: string, more: Partial<RequestSummary> = {}) =>
    request({ ref: asRequestRef(`req-0000000${digit}`), brokerName, ...more });
  const requests = [
    named('1', 'zeta', { sentAt: daysAgo(1) }),
    named('2', 'Émile & Co', { state: 'refused', sentAt: daysAgo(9) }),
    named('3', 'Beta', { state: 'draft', sentAt: undefined } as object),
    named('4', 'alpha', { state: 'form', via: 'form', sentAt: daysAgo(5) }),
    named('5', 'Alpha 10', { state: 'made_up', sentAt: daysAgo(5) }),
    named('6', 'Alpha 9', { sentAt: daysAgo(4), reminder: 'sent', remindedAt: daysAgo(3) }),
  ];
  const lines = linesOf(
    {
      requests,
      waiting: [],
      replies: [],
      damagedReplies: [],
      putAway: nothingAway,
      isBehind: false,
    },
    context,
  );
  const names = (of: typeof lines): string[] => of.map(({ company }) => company);

  it('is sorted as somebody asks for it', () => {
    const urgent = ['Beta', 'alpha', 'Alpha 10', 'Émile & Co', 'Alpha 9', 'zeta'];
    expect(names(sorted(lines))).toEqual(urgent);
    expect(names(sorted(lines, 'urgent'))).toEqual(urgent);
    expect(names(sorted(lines, 'company'))).toEqual([
      ...['alpha', 'Alpha 9', 'Alpha 10', 'Beta', 'Émile & Co', 'zeta'],
    ]);
    // What never went has no place among the days.
    expect(names(sorted(lines, 'newest'))).toEqual([
      ...['zeta', 'Alpha 9', 'alpha', 'Alpha 10', 'Émile & Co', 'Beta'],
    ]);
    expect(names(sorted(lines, 'oldest'))).toEqual([
      ...['Émile & Co', 'alpha', 'Alpha 10', 'Alpha 9', 'zeta', 'Beta'],
    ]);
  });

  it('is searched by a part of the name, in capitals or not', () => {
    expect(names(filtered(lines, { search: ' ALPHA ' }))).toEqual(['alpha', 'Alpha 10', 'Alpha 9']);
    expect(names(filtered(lines, { search: 'émile' }))).toEqual(['Émile & Co']);
    expect(filtered(lines, { search: '%' })).toEqual([]);
    expect(filtered(lines, { search: ' ' })).toHaveLength(6);
  });

  it('holds only those of one group when somebody asks for it', () => {
    expect(names(filtered(lines, { bucket: 'needs_you' }))).toEqual(['Beta', 'alpha']);
    expect(names(filtered(lines, { bucket: 'unknown' }))).toEqual(['Alpha 10']);
    expect(filtered(lines, { bucket: 'needs_you', search: 'zeta' })).toEqual([]);
  });

  it('gives each request what belongs to it, and no other', () => {
    const [first, second] = [asRequestRef('req-00000001'), asRequestRef('req-00000003')];
    const mixed = linesOf(
      {
        requests,
        putAway: nothingAway,
        isBehind: false,
        waiting: [note({ ref: second, followUp: 'answer-wants_details' })],
        replies: [reply({ ref: first })],
        damagedReplies: [],
      },
      context,
    );
    expect(mixed.map(({ toDo }) => toDo)).toEqual([
      ...['read-reply', 'complain', 'details', 'fill-in-form', 'look', undefined],
    ]);
  });

  it('is counted by group, with what is to do and what comes next in their order', () => {
    const summary = summaryOf(lines);
    expect(summary.counts).toEqual({
      needs_you: 2,
      waiting_on_broker: 2,
      they_say_resolved: 0,
      needs_escalation: 1,
      closed: 0,
    });
    expect(summary.unknown).toBe(1);
    expect(names([...summary.toDo])).toEqual(['Beta', 'alpha', 'Alpha 10', 'Émile & Co']);
    // The end of the days after the reminder is sooner than the other reminder.
    expect(names([...summary.next])).toEqual(['Alpha 9', 'zeta']);
  });
});
