import { describe, expect, it } from 'vitest';
import { checkEvent } from '../events/events.js';
import type { Happened } from '../events/raise-events.js';
import type { JobKind } from '../jobs/job.js';
import type { StoredRequests } from '../ports/request-repository.js';
import type { UpstreamRequest, WaitingLetter } from '../ports/upstream.js';
import { fromRecord } from '../requests/from-record.js';
import { SENT_AT, draft, record, ref, sent, waits } from '../requests/test-support.js';
import { whatHappened } from './what-happened.js';

const [A, B] = ['0000000a', '0000000b'];
const NOTHING_DAMAGED = { record: [], requests: [], waiting: [], sent: [] };

function stored(
  requests: readonly UpstreamRequest[],
  waiting: readonly WaitingLetter[] = [],
  damaged: Partial<StoredRequests['damaged']> = {},
): StoredRequests {
  return {
    version: '1',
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
const told = (before: StoredRequests | undefined, after: StoredRequests, by?: JobKind): string[] =>
  said(whatHappened(before, after, by));

const answer = (followUp: string): WaitingLetter => waits(A, { kind: 'answer', followUp });
const reminder = waits(A, { kind: 'reminder', followUp: 'reminder' });
const notice = waits(A, { kind: 'final-notice', followUp: 'final-notice' });
const waiting = stored([sent(A)]);

describe('[events] what happened to the requests of a person', () => {
  it.each<[string, StoredRequests, StoredRequests, string[]]>([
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
      stored([draft(A, { sentAt: SENT_AT })], [waits(A)]),
      stored([sent(A)]),
      [`batch_sent.firstLetters: req-${A}`],
    ],
    [
      'an answer went',
      stored([sent(A, { state: 'answered', answer: 'queued' })], [answer('answer-refused')]),
      stored([sent(A, { state: 'answered', answer: 'sent' })]),
      [`batch_sent.answers: req-${A}`],
    ],
    [
      'a reminder went',
      stored([sent(A, { reminder: 'queued' })], [reminder]),
      stored([sent(A, { reminder: 'sent' })]),
      [`batch_sent.reminders: req-${A}`],
    ],
    [
      'a final notice went',
      stored([sent(A, { state: 'refused' })], [notice]),
      stored([sent(A, { state: 'refused' })]),
      [`batch_sent.finalNotices: req-${A}`],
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
    expect(told(before, after, 'send_approved')).toEqual(expected);
    expect(told(after, after, 'send_approved')).toEqual([]);
    expect(told(undefined, after, 'send_approved')).toEqual([]);
  });

  it('is one event for each kind, whatever a job did', () => {
    const after = stored([sent(A), draft(B)], [waits(B)]);
    expect(whatHappened(stored([draft(A)], [waits(A)]), after, 'chase')).toEqual([
      { kind: 'letters_ready', payload: { firstLetters: [ref(B)] } },
      { kind: 'batch_sent', payload: { firstLetters: [ref(A)] } },
    ]);
  });

  it('is not told as sent by the app when the person did it by hand', () => {
    const before = stored([draft(A), sent(B, { reminder: 'queued' })], [waits(A)]);
    const after = stored([sent(A), sent(B, { reminder: 'sent' })]);
    expect(told(before, after, 'act')).toEqual([]);
    expect(told(before, after)).toHaveLength(2);
  });

  it('is a final notice that went only if letters were sent, because it can also be set aside', () => {
    const before = stored([sent(A, { state: 'refused' })], [notice]);
    const after = stored([sent(A, { state: 'refused' })]);
    for (const by of ['act', 'prepare', undefined] as const) {
      expect(told(before, after, by)).toEqual([]);
    }
    expect(told(before, after, 'chase')).toHaveLength(1);
  });

  it('is not told of a form that was sent as if a letter went', () => {
    const before = stored([draft(A, { via: 'form' })]);
    expect(told(before, stored([sent(A, { via: 'form' })]), 'send_approved')).toEqual([]);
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
