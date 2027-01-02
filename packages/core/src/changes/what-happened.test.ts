import { describe, expect, it } from 'vitest';
import { checkEvent } from '../events/events.js';
import type { Happened } from '../events/raise-events.js';
import type { StoredRequests } from '../ports/request-repository.js';
import type { UpstreamRequest, WaitingLetter } from '../ports/upstream.js';
import { NOTHING_KEPT_BACK, type KeptBack } from '../requests/kept-back.js';
import { fromRecord, type ReadRequests } from '../requests/from-record.js';
import {
  SENT_AT,
  draft,
  record,
  ref,
  replied,
  sent,
  waits,
  went,
} from '../requests/test-support.js';
import { whatHappened } from './what-happened.js';

const [A, B] = ['0000000a', '0000000b'];
const NOTHING_DAMAGED = { record: [], requests: [], waiting: [], sent: [] };

/** What is stored, and what was read of it. */
type Known = StoredRequests & Pick<ReadRequests, 'went' | 'replied'>;

function stored(
  requests: readonly UpstreamRequest[],
  waiting: readonly WaitingLetter[] = [],
  damaged: Partial<StoredRequests['damaged']> = {},
): Known {
  return {
    version: '1',
    lettersVersion: 'list-1',
    readAt: SENT_AT,
    readFrom: 'before',
    mark: { kind: 'none' },
    ...fromRecord(record(requests, waiting)),
    damaged: { ...NOTHING_DAMAGED, ...damaged },
  };
}
const EMPTY = stored([]);

/** What a list says, as `kind.list: refs`. */
function said(happened: readonly Happened[]): string[] {
  for (const each of happened) checkEvent(each);
  return happened
    .flatMap(({ kind, payload }) =>
      Object.entries(payload).map(
        ([name, refs]) => `${kind}.${name}: ${(refs as readonly string[]).join(' ')}`,
      ),
    )
    .sort();
}
const told = (before: StoredRequests | undefined, after: Known): string[] =>
  said(whatHappened(before, after));

const answer = (followUp: string): WaitingLetter => waits(A, { kind: 'answer', followUp });
const reminder = waits(A, { kind: 'reminder', followUp: 'reminder' });
const notice = waits(A, { kind: 'final-notice', followUp: 'final-notice' });
const waiting = stored([sent(A)]);

describe('[events] a reminder that is kept back', () => {
  const keptBack: KeptBack = {
    requests: new Map([[ref(A), { reason: 'left-out', since: SENT_AT }]]),
    damaged: [],
  };
  const before = stored([sent(A), sent(B)]);
  const newsOf = (after: Known, kept = keptBack) => said(whatHappened(before, after, kept));

  it('is no news when it waits after a job that was cut off, and every other one is', () => {
    const queued = { reminder: 'queued' } as const;
    const waitsAgain = stored([sent(A, queued)], [reminder]);
    expect(newsOf(waitsAgain)).toEqual([]);
    expect(newsOf(waitsAgain, NOTHING_KEPT_BACK)).toEqual([`request_overdue.requests: req-${A}`]);
    const other = waits(B, { kind: 'reminder', followUp: 'reminder' });
    expect(newsOf(stored([sent(A, queued), sent(B, queued)], [reminder, other]))).toEqual([
      `request_overdue.requests: req-${B}`,
    ]);
  });

  it('is news when it became a form, which the person sees', () => {
    const form = stored([sent(A, { state: 'form', via: 'form', reminder: 'queued' })]);
    expect(newsOf(form)).toEqual([`request_overdue.requests: req-${A}`]);
  });
});

describe('[events] what happened to the requests of a person', () => {
  it.each<[string, StoredRequests, Known, string[]]>([
    [
      'a first letter was written',
      EMPTY,
      stored([draft(A), draft(B)], [waits(A), waits(B)]),
      [`letters_ready.firstLetters: req-${A} req-${B}`],
    ],
    [
      'an answer was written',
      waiting,
      stored([sent(A, { state: 'answered', answer: 'queued' })], [answer('answer-refused')]),
      [`letters_ready.answers: req-${A}`],
    ],
    [
      'a letter of a kind that the app does not know was written',
      waiting,
      stored([sent(A)], [waits(A, { kind: 'other', followUp: 'news' })]),
      [`letters_ready.answers: req-${A}`],
    ],
    [
      'they want to see an identity',
      waiting,
      stored([sent(A, { state: 'answered', answer: 'queued' })], [answer('answer-wants_id')]),
      [`action_needed.identity: req-${A}`],
    ],
    [
      'they want more details',
      waiting,
      stored([sent(A, { state: 'answered', answer: 'queued' })], [answer('answer-wants_details')]),
      [`action_needed.details: req-${A}`],
    ],
    [
      'there is a form to fill in',
      EMPTY,
      stored([draft(A, { via: 'form' }), draft(B, { state: 'form' })]),
      [`action_needed.forms: req-${A} req-${B}`],
    ],
    [
      'their form does not work',
      waiting,
      stored([sent(A, { state: 'form_blocked', via: 'form' })]),
      [`action_needed.forms: req-${A}`],
    ],
    [
      'their only form demands an identity card',
      waiting,
      stored([sent(A, { state: 'id_wall' })]),
      [`action_needed.identity: req-${A}`],
    ],
    [
      'a letter came back',
      waiting,
      stored([sent(A, { state: 'bounced' })]),
      [`action_needed.notDelivered: req-${A}`],
    ],
    [
      'they asked for something and no answer went',
      waiting,
      stored([sent(A, { state: 'answered', answer: 'not_sent' })]),
      [`action_needed.unclear: req-${A}`],
    ],
    [
      'a reminder was written',
      waiting,
      stored([sent(A, { reminder: 'queued' })], [reminder]),
      [`request_overdue.requests: req-${A}`],
    ],
    [
      'a reminder became a form',
      waiting,
      stored([sent(A, { state: 'form', via: 'form', reminder: 'queued' })]),
      [`request_overdue.requests: req-${A}`],
    ],
    [
      'they refused twice',
      waiting,
      stored([sent(A, { state: 'refused' })], [notice]),
      [`final_notice_due.requests: req-${A}`],
    ],
    [
      'letters went',
      stored([draft(A), draft(B)], [waits(A), waits(B)]),
      stored([sent(A), draft(B)], [waits(B)]),
      [`batch_sent.firstLetters: req-${A}`],
    ],
    [
      'a letter went again',
      stored([sent(A, { state: 'draft' })], [waits(A)]),
      stored([went(sent(A), 'first-letter')]),
      [`batch_sent.firstLetters: req-${A}`],
    ],
    [
      'an answer went',
      stored([sent(A, { state: 'answered', answer: 'queued' })], [answer('answer-refused')]),
      stored([went(sent(A), 'answer', { state: 'answered', answer: 'sent' })]),
      [`batch_sent.answers: req-${A}`],
    ],
    [
      'a reminder went',
      stored([sent(A, { reminder: 'queued' })], [reminder]),
      stored([went(sent(A), 'reminder', { reminder: 'sent' })]),
      [`batch_sent.reminders: req-${A}`],
    ],
    [
      'a final notice went',
      stored([sent(A, { state: 'refused' })], [notice]),
      stored([went(sent(A), 'final-notice', { state: 'refused' })]),
      [`batch_sent.finalNotices: req-${A}`],
    ],
    [
      'the mail server refused the address of a final notice',
      stored([sent(A, { state: 'refused' })], [notice]),
      stored([sent(A, { state: 'bounced' })]),
      [`action_needed.notDelivered: req-${A}`],
    ],
    [
      'it refused the new address of a letter that goes again, and there is no form',
      stored([sent(A, { state: 'draft' })], [waits(A)]),
      stored([sent(A, { state: 'bounced' })]),
      [`action_needed.notDelivered: req-${A}`],
    ],
    [
      'the company answered before a letter went again, and a job read that',
      stored([sent(A, { state: 'draft' })], [waits(A)]),
      stored([went(sent(A), 'first-letter', { byHand: true, state: 'acknowledged' })]),
      [],
    ],
    [
      'an answer and a reminder of the same request went',
      stored([sent(A, { state: 'answered' })], [answer('answer-refused'), reminder]),
      stored([went(went(sent(A), 'answer'), 'reminder', { state: 'answered', answer: 'sent' })]),
      [`batch_sent.answers: req-${A}`, `batch_sent.reminders: req-${A}`],
    ],
    [
      'an answer went after another one that was sent before',
      stored([went(sent(A), 'answer', { state: 'answered', answer: 'sent' })]),
      stored([went(went(sent(A), 'answer'), 'answer', { state: 'answered', answer: 'sent' })]),
      [`batch_sent.answers: req-${A}`],
    ],
    [
      'a letter was written and went in one job',
      EMPTY,
      stored([sent(A)]),
      [`batch_sent.firstLetters: req-${A}`],
    ],
    [
      'a reminder went although an answer of its request came back just before',
      stored([sent(A, { state: 'answered' })], [answer('answer-refused'), reminder]),
      stored([
        sent(A, { state: 'bounced', letterIds: [...(sent(A).letterIds ?? []), '<2@example.org>'] }),
      ]),
      [`action_needed.notDelivered: req-${A}`, `batch_sent.reminders: req-${A}`],
    ],
    [
      'they say it is done, which their reply tells',
      waiting,
      stored([sent(A, { state: 'done' })]),
      [],
    ],
    [
      'a letter was taken out',
      stored([draft(A)], [waits(A)]),
      stored([draft(A, { state: 'skipped' })]),
      [],
    ],
    ['a request is gone', stored([draft(A)], [waits(A)]), EMPTY, []],
  ])('is told when %s, and once', (_what, before, after, expected) => {
    expect(told(before, after)).toEqual(expected);
    expect(told(after, after)).toEqual([]);
    expect(told(undefined, after)).toEqual([]);
  });

  it('is one event for each kind, whatever a job did', () => {
    const after = stored([sent(A), draft(B)], [waits(B)]);
    expect(whatHappened(stored([draft(A)], [waits(A)]), after)).toEqual([
      { kind: 'letters_ready', payload: { firstLetters: [ref(B)] } },
      { kind: 'batch_sent', payload: { firstLetters: [ref(A)] } },
    ]);
  });

  it('is not told as sent by the app when the person did it by hand', () => {
    const { letterIds: _none, ...byHand } = sent(A);
    const before = stored([draft(A), sent(B, { reminder: 'queued' })], [waits(A)]);
    const after = stored([byHand, went(sent(B), 'reminder', { byHand: true, reminder: 'sent' })]);
    expect(told(before, after)).toEqual([]);
  });

  it('is not told as sent when only letters from before were mailed', () => {
    const twice = went(sent(A), 'answer', { reminder: 'queued' });
    const after = stored([went(twice, 'reminder', { byHand: true, reminder: 'sent' })]);
    expect(told(stored([twice]), after)).toEqual([]);
  });

  it('is not that a final notice went when it was set aside', () => {
    const before = stored([sent(A, { state: 'refused' })], [notice]);
    expect(told(before, stored([sent(A, { state: 'refused' })]))).toEqual([]);
  });

  it('is told of letters that went also when upstream has only the ids of the last ones', () => {
    const ids = Array.from({ length: 11 }, (_, index) => `<${String(index)}@example.org>`);
    const before = stored([sent(A, { letterIds: ids.slice(0, 10) })]);
    const after = stored([went(sent(A), 'reminder', { letterIds: ids.slice(1) })]);
    expect(told(before, after)).toEqual([`batch_sent.reminders: req-${A}`]);
  });

  it('is not told of a form that was sent as if a letter went', () => {
    const before = stored([draft(A, { via: 'form' })]);
    expect(told(before, stored([sent(A, { via: 'form', letterIds: [] })]))).toEqual([]);
  });

  it('never holds what is no reference of upstream', () => {
    expect(
      told(EMPTY, stored([draft('marker@example.org')], [waits('marker@example.org')])),
    ).toEqual([]);
  });
});

describe('[events] what happened when something stored was damaged', () => {
  const after = stored([draft(A), draft(B)], [waits(A), waits(B)]);
  const place = 'request_view.state';

  it('says nothing of a request that could not be read, and tells of the others', () => {
    const damaged = { requests: [{ ref: ref(A), place, went: false, saved: { log: [] } }] };
    expect(told(stored([], [], damaged), after)).toEqual([`letters_ready.firstLetters: req-${B}`]);
  });

  it.each([
    ['has no reference', undefined],
    ['has one that may be wrong', ref('0000000c')],
  ])('takes no request for new when a damaged one %s', (_what, its) => {
    const damaged = { requests: [{ ref: its, place, went: false }] };
    const before = stored([draft(A)], [], damaged);
    // The app knows the first one, and that its letter is new.
    expect(told(before, after)).toEqual([`letters_ready.firstLetters: req-${A}`]);
  });

  it('takes no letter for new that could not be read', () => {
    const requests = [draft(A), draft(B)];
    const named = { waiting: [{ ref: ref(A), place: 'letter.kind' }] };
    expect(told(stored(requests, [], named), after)).toEqual([
      `letters_ready.firstLetters: req-${B}`,
    ]);
    const unnamed = { waiting: [{ ref: undefined, place: 'letter.kind' }] };
    expect(told(stored(requests, [], unnamed), after)).toEqual([]);
  });
});

describe('[events] [replies] what is told of the replies of companies', () => {
  const inWork = sent(A);
  const known = stored([inWork, sent(B)]);

  it.each<[string, UpstreamRequest, readonly WaitingLetter[], string[]]>([
    [
      'one that needs nothing',
      replied(inWork, ['received']),
      [],
      [`reply_received.requests: req-${A}`],
    ],
    [
      'a receipt and an answer at once',
      replied(inWork, ['received', 'done'], { state: 'done' }),
      [],
      [`reply_received.requests: req-${A}`],
    ],
    [
      'one that nobody understands',
      replied(inWork, ['unclear']),
      [],
      [`action_needed.unclear: req-${A}`],
    ],
    [
      'one of a kind that the app does not know',
      replied(inWork, ['wants_a_call']),
      [],
      [`action_needed.unclear: req-${A}`],
    ],
    [
      'one with a link, after a receipt',
      replied(inWork, ['received', 'click_link']),
      [],
      [`action_needed.links: req-${A}`],
    ],
    [
      'one for which an answer was written',
      replied(inWork, ['wants_id'], { state: 'answered', answer: 'queued' }),
      [answer('answer-wants_id')],
      [`action_needed.identity: req-${A}`],
    ],
    [
      'a letter that came back',
      replied(inWork, ['bounced'], { state: 'bounced' }),
      [],
      [`action_needed.notDelivered: req-${A}`],
    ],
  ])('%s is told once', (_what, now, letters, expected) => {
    const after = stored([now, sent(B)], letters);
    expect(told(known, after)).toEqual(expected);
    // It is stored now, so a look that finds nothing new tells nothing.
    expect(told(after, after)).toEqual([]);
  });

  it('is news also when nothing else of the request changed since the reply before', () => {
    const before = stored([replied(inWork, ['received'])]);
    const after = stored([replied(replied(inWork, ['received']), ['received'])]);
    expect(told(before, after)).toEqual([`reply_received.requests: req-${A}`]);
  });

  it('is nothing for somebody of whom nothing was known, nor for a request that was damaged', () => {
    const after = stored([replied(inWork, ['unclear'])]);
    expect(told(undefined, after)).toEqual([]);
    const damaged = [{ ref: ref(A), place: 'request.log', went: true }];
    expect(told(stored([sent(B)], [], { requests: damaged }), after)).toEqual([]);
  });
});

describe('[events] a request that the removal tool does nothing more for', () => {
  const notCovered = new Set([ref(A)]);
  const from = (before: Known, after: Known) =>
    said(whatHappened({ ...before, notCovered }, after));

  it('is no news when something is written that does not go, and every other one is', () => {
    const queued = { state: 'answered', answer: 'queued' } as const;
    expect(from(waiting, stored([sent(A, queued)], [answer('answer-refused')]))).toEqual([]);
    const moved = [sent(A, { state: 'draft' }), sent(B, { state: 'draft' })];
    expect(from(stored([sent(A), sent(B)]), stored(moved, [waits(A), waits(B)]))).toEqual([
      `letters_ready.firstLetters: req-${B}`,
    ]);
    const overdue = stored([sent(A, { reminder: 'queued' })], [reminder]);
    expect(from(waiting, overdue)).toEqual([]);
  });

  it('asks nobody to fill in a form', () => {
    const form = { state: 'form', via: 'form' } as const;
    expect(from(waiting, stored([sent(A, form)]))).toEqual([]);
    for (const noLongerHandled of ['left-out', 'off-the-list'] as const) {
      expect(told(waiting, stored([sent(A, { ...form, noLongerHandled })]))).toEqual([]);
    }
    const leftOut = stored([sent(A, { ...form, noLongerHandled: 'left-out' })]);
    // Somebody undid it, so there is something to do once more.
    expect(told(leftOut, stored([sent(A, form)]))).toEqual([`action_needed.forms: req-${A}`]);
  });

  it('still tells of what the company answered', () => {
    const gone = { state: 'bounced' } as const;
    expect(from(waiting, stored([sent(A, gone)]))).toEqual([
      `action_needed.notDelivered: req-${A}`,
    ]);
    const answered = stored(
      [replied(sent(A), ['refused'], { state: 'answered', answer: 'queued' })],
      [answer('answer-refused')],
    );
    expect(from(waiting, answered)).toEqual([`action_needed.unclear: req-${A}`]);
  });

  it.each([
    ['refused', 'unclear'],
    ['wants_id', 'identity'],
    ['wants_details', 'details'],
  ])('never says that a reply needs nothing when it is %s, as no answer goes', (kind, name) => {
    for (const reply of [[kind], ['received', kind]]) {
      // The removal tool leaves the request as it was.
      const now = stored([replied(sent(A), reply)]);
      expect(from(waiting, now)).toEqual([`action_needed.${name}: req-${A}`]);
      const off = { noLongerHandled: 'off-the-list' } as const;
      expect(told(waiting, stored([replied(sent(A, off), reply)]))).toEqual([
        `action_needed.${name}: req-${A}`,
      ]);
      // With a way, the answer that waits is the news.
      expect(told(waiting, stored([replied(sent(A), reply)]))).toEqual([
        `reply_received.requests: req-${A}`,
      ]);
    }
    const twice = stored([replied(sent(A), [kind], { state: 'refused' })]);
    expect(from(waiting, twice)).toEqual([`final_notice_due.requests: req-${A}`]);
    const done = stored([replied(sent(A), ['done'], { state: 'done' })]);
    expect(from(waiting, done)).toEqual([`reply_received.requests: req-${A}`]);
  });
});
