import { describe, expect, it } from 'vitest';
import { asPersonId, asRequestRef } from '../ids.js';
import { JOB_FAILURES } from '../jobs/job-failure.js';
import {
  EVENT_SEVERITY,
  EventError,
  KINDS_SENT_OUTSIDE,
  checkEvent,
  joinPayloads,
  newEvent,
  readPayload,
  requestsIn,
  type EventKind,
  type EventPayload,
} from './events.js';

const [one, two, three] = ['req-00000001', 'req-00000002', 'req-00000003'].map(asRequestRef) as [
  ReturnType<typeof asRequestRef>,
  ReturnType<typeof asRequestRef>,
  ReturnType<typeof asRequestRef>,
];

describe('newEvent', () => {
  it('uses the default severity for the kind (Notifications, Events)', () => {
    const event = newEvent(
      'credentials_failed',
      asPersonId('p1'),
      new Date('2026-12-29T00:00:00Z'),
    );
    expect(event.severity).toBe('critical');
  });

  it('defines the eleven event kinds from the design', () => {
    expect(Object.keys(EVENT_SEVERITY).sort()).toEqual(
      [
        'action_needed',
        'batch_sent',
        'credentials_failed',
        'final_notice_due',
        'job_failed',
        'letters_ready',
        'reminder_ready',
        'reply_received',
        'request_overdue',
        'weekly_digest',
        'work_on_hold',
      ].sort(),
    );
  });
});

describe('[notify-routing] what goes outside when nobody chose', () => {
  it('is what needs the person, as the approved mock-ups show it', () => {
    expect([...KINDS_SENT_OUTSIDE].sort()).toEqual([
      'action_needed',
      'credentials_failed',
      'final_notice_due',
      'job_failed',
      'reminder_ready',
      'request_overdue',
      'work_on_hold',
    ]);
    const important = Object.entries(EVENT_SEVERITY).filter(([, severity]) => severity !== 'info');
    expect(important.map(([kind]) => kind).sort()).toEqual([...KINDS_SENT_OUTSIDE].sort());
  });
});

describe('[notify-privacy] what an event can hold', () => {
  const eventWith = (kind: string, payload: unknown) => ({
    ...newEvent('job_failed', asPersonId('p1'), new Date(0)),
    kind: kind as EventKind,
    payload: payload as EventPayload,
  });

  it('is the references of requests, under the names of its kind', () => {
    expect(() => {
      checkEvent(eventWith('letters_ready', { firstLetters: [one, two], reminders: [three] }));
      checkEvent(eventWith('action_needed', { identity: [one] }));
      checkEvent(eventWith('job_failed', {}));
    }).not.toThrow();
  });

  it('is why a job failed, in a word from the list', () => {
    expect(() => {
      for (const reason of JOB_FAILURES) checkEvent(eventWith('job_failed', { reason }));
      checkEvent(eventWith('job_failed', { reason: 'cut-off', byItself: true }));
    }).not.toThrow();
  });

  it.each([
    ['a name as a reference', 'reply_received', { requests: ['Pellworth Contacts'] }],
    ['an address as a reference', 'reply_received', { requests: ['privacy@broker.example.org'] }],
    ['text behind a reference', 'reply_received', { requests: ['req-00000001\nDear Ann'] }],
    ['a text for the list', 'reply_received', { requests: 'req-00000001' }],
    ['a number', 'reply_received', { requests: [12345678] }],
    ['another name', 'reply_received', { requests: [one], text: 'Dear Ann' }],
    ['a name of another kind', 'job_failed', { requests: [one] }],
    ['a name that every object has', 'reply_received', { requests: [one], toString: [two] }],
    ['no request', 'reply_received', {}],
    ['only an empty list', 'letters_ready', { firstLetters: [] }],
    ['no object', 'job_failed', 'Dear Ann'],
    ['a list', 'job_failed', ['Dear Ann']],
    ['nothing', 'job_failed', null],
    ['a kind that is none', 'constructor', {}],
    ['a sentence as the reason', 'job_failed', { reason: 'Dear Ann' }],
    ['a list of reasons', 'job_failed', { reason: ['cut-off'] }],
    ['no reason under its name', 'job_failed', { reason: undefined }],
    ['a reason and something else', 'job_failed', { reason: 'cut-off', text: 'Dear Ann' }],
    ['that a hold is not over', 'work_on_hold', { over: false }],
    ['a hold with text', 'work_on_hold', { over: true, text: 'Dear Ann' }],
    ['an end of another kind', 'job_failed', { over: true }],
    ['a word for what came by itself', 'job_failed', { reason: 'cut-off', byItself: 'Dear Ann' }],
    ['no to what came by itself', 'job_failed', { reason: 'cut-off', byItself: false }],
    ['another kind that came by itself', 'credentials_failed', { byItself: true }],
    ['a reason of another kind', 'reply_received', { requests: [one], reason: 'cut-off' }],
  ])('is not %s', (_what, kind, payload) => {
    let thrown: unknown;
    try {
      checkEvent(eventWith(kind, payload));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(EventError);
    expect((thrown as Error).message).not.toMatch(/Ann|Pellworth|example|12345678/);
  });
});

describe('[notify-dedup] payloads of the same kind', () => {
  it('are joined, with each request once', () => {
    const first = { firstLetters: [one, one, two] };
    const joined = joinPayloads('letters_ready', first, { firstLetters: [two, three] });
    expect(joined).toEqual({ payload: { firstLetters: [one, two, three] }, hasMore: true });
  });

  it('say whether the second one had anything new', () => {
    const both = { firstLetters: [one, two], answers: [three] };
    expect(joinPayloads('letters_ready', both, { answers: [three] })).toEqual({
      payload: both,
      hasMore: false,
    });
    expect(joinPayloads('letters_ready', both, { answers: [one] }).hasMore).toBe(true);
  });

  it('name each request once, whatever it is there for', () => {
    expect(requestsIn({ firstLetters: [one, two], answers: [two, three] })).toEqual([
      one,
      two,
      three,
    ]);
    expect(requestsIn({})).toEqual([]);
    expect(requestsIn({ reason: 'cut-off' })).toEqual([]);
  });

  it('keep the first reason, and add one where there was none', () => {
    const [first, later] = [{ reason: 'cut-off' }, { reason: 'other' }] as const;
    expect(joinPayloads('job_failed', first, first)).toEqual({ payload: first, hasMore: false });
    expect(joinPayloads('job_failed', first, later)).toEqual({ payload: first, hasMore: false });
    expect(joinPayloads('job_failed', first, {})).toEqual({ payload: first, hasMore: false });
    expect(joinPayloads('job_failed', {}, later)).toEqual({ payload: later, hasMore: true });
    expect(joinPayloads('job_failed', {}, {})).toEqual({ payload: {}, hasMore: false });
    const byItself = { ...first, byItself: true } as const;
    expect(joinPayloads('job_failed', byItself, first)).toEqual({
      ...{ payload: byItself, hasMore: false },
    });
  });
});

describe('[data-model] a stored payload', () => {
  it('is read as it was saved', () => {
    const payload = { forms: [one], unclear: [two] };
    expect(readPayload('action_needed', payload)).toEqual(payload);
  });

  it('loses what another version of the app had in it', () => {
    const stored = { forms: [one], brokerName: 'Pellworth Contacts', requests: [two] };
    expect(readPayload('action_needed', stored)).toEqual({ forms: [one] });
  });

  it('can say why a job failed, and need not', () => {
    expect(readPayload('job_failed', { reason: 'cut-off' })).toEqual({ reason: 'cut-off' });
    const byItself = { reason: 'cut-off', byItself: true } as const;
    expect(readPayload('job_failed', byItself)).toEqual(byItself);
    expect(readPayload('job_failed', { ...byItself, byItself: 'yes' })).toEqual({
      reason: 'cut-off',
    });
    expect(readPayload('job_failed', {})).toEqual({});
    // Of another version, or damaged. The message is worth more than its reason.
    for (const reason of ['a new reason', 5, null]) {
      expect(readPayload('job_failed', { reason })).toEqual({ reason: 'other' });
    }
    expect(readPayload('reply_received', { requests: [one], reason: 'cut-off' })).toEqual({
      requests: [one],
    });
  });

  it.each([null, 'text', 5, [one], { forms: 'req-00000001' }, { forms: ['text'] }])(
    'is damaged when it can be none (%#)',
    (stored) => {
      expect(readPayload('action_needed', stored)).toBeUndefined();
    },
  );
});
