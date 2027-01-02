import { mapStatus, type UpstreamRequest } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { DamagedStateError } from './errors.js';
import { fixtureNames, fixtureText, rawFixture } from './fixtures.test-helper.js';
import { parseUpstreamState } from './parse-state.js';
import { parseUpstreamRecord } from './record.js';
import type { RequestView, UpstreamStateView } from './state-view.js';

/** [ref, broker, state, via, sent at, due at], in file order. Times are upstream's epoch seconds. */
type Row = readonly [string, string, string, 'email' | 'form', number?, number?];
interface Expected {
  readonly requests: readonly Row[];
  readonly queued: readonly (readonly [ref: string, label: string])[];
}

const DAY = 86_400;
const sent = (at: number): [number, number] => [at, at + 30 * DAY];
const MARKED = 1_798_506_841;

const stateOf16Dec: Expected = {
  requests: [
    ['req-8efbb2aa', '01Advertising Inc.', 'sent', 'email', ...sent(1_798_496_751)],
    ['req-27f1548d', '33 Mile Radius LLC', 'sent', 'email', ...sent(1_798_496_753)],
    ['req-08d3d503', '33Across, Inc.', 'draft', 'email'],
  ],
  queued: [],
};

const EXPECTED: Readonly<Record<string, Expected>> = {
  v1203: {
    requests: [
      ['req-b7fd9dfd', '01Advertising Inc.', 'answered', 'email', ...sent(1_798_496_781)],
      ['req-11d775dd', '33 Mile Radius LLC', 'sent', 'email', ...sent(1_798_496_781)],
      ['req-a2eb2110', '33Across, Inc.', 'draft', 'email'],
    ],
    queued: [['req-b7fd9dfd', 'answer-wants_id']],
  },
  v1209: {
    requests: [
      ['req-ab2a06cd', '01Advertising Inc.', 'answered', 'email', ...sent(1_798_496_781)],
      ['req-b66af25c', '33 Mile Radius LLC', 'sent', 'email', ...sent(1_798_496_781)],
      ['req-e39e4a5e', '33Across, Inc.', 'draft', 'email'],
    ],
    queued: [['req-ab2a06cd', 'answer-wants_id']],
  },
  v1216: stateOf16Dec,
  'head-after-load-v1216': stateOf16Dec,
  v1228: {
    requests: [
      ['req-fe49ac91', 'Synthetic Broker Pty Ltd', 'bounced', 'email', ...sent(MARKED)],
      ['req-c6348835', '01Advertising Inc.', 'draft', 'email'],
      ['req-3c050abf', '33 Mile Radius LLC', 'sent', 'email', ...sent(MARKED)],
      ['req-373a3496', '33Across, Inc.', 'acknowledged', 'email', ...sent(MARKED)],
      ['req-55598c7a', '365DataSolutions, LLC', 'answered', 'email', ...sent(MARKED)],
      ['req-437b11d6', '5x5 US, LLC', 'done', 'email', ...sent(MARKED)],
      ['req-32aa334d', '6sense Insights, Inc.', 'no_record', 'email', ...sent(MARKED)],
      ['req-62bb3b95', 'A Direct Marketing Inc', 'refused', 'email', ...sent(MARKED)],
      ['req-836017f1', 'Above Data, Inc.', 'suppressed', 'email', ...sent(MARKED)],
      [
        'req-74e56030',
        'Accudata Integrated Marketing, LLC',
        'form_followup',
        'form',
        ...sent(MARKED),
      ],
      ['req-208b8e02', 'ACH, Address Clearing House', 'form', 'form', ...sent(MARKED)],
      ['req-ee9cd97e', 'ACREMAPS LLC', 'acknowledged', 'email', ...sent(MARKED)],
      ['req-4c443394', 'Accurate Append Inc.', 'draft', 'form'],
      ['req-16723ebb', 'CIVIC ELEMENT LLC', 'sent', 'form', ...sent(MARKED)],
      ['req-a5af62be', 'ContactOut Limited', 'form_blocked', 'form'],
      ['req-9be50a2d', 'CoreLogic Solutions, LLC', 'id_wall', 'form'],
    ],
    queued: [
      ['req-55598c7a', 'answer-wants_id'],
      ['req-62bb3b95', 'final-notice'],
      ['req-74e56030', 'answer-form_broken'],
    ],
  },
  v1230: {
    requests: [
      ['req-bd6ed42a', 'Alpha Synthetic', 'answered', 'email', ...sent(1_798_712_176)],
      ['req-727d685b', 'Bravo Synthetic', 'done', 'email', ...sent(1_798_712_176)],
      ['req-cd53719e', 'Charlie Synthetic', 'acknowledged', 'email', ...sent(1_798_712_176)],
      ['req-1a4b538b', 'Delta Synthetic', 'sent', 'email', ...sent(1_798_712_176)],
      ['req-4778765d', 'Echo Synthetic', 'draft', 'email'],
      ['req-87e0ff79', 'Foxtrot Synthetic', 'answered', 'email', ...sent(1_798_712_176)],
    ],
    queued: [['req-bd6ed42a', 'answer-wants_id']],
  },
  v1231: {
    requests: [
      // By letter on the first of January, and then by its form.
      ['req-a2397f32', 'Alpha Synthetic', 'answered', 'form', 1_798_786_918, 1_801_378_925],
      ['req-7ef4af36', 'Bravo Synthetic', 'done', 'email', ...sent(1_798_786_920)],
      ['req-9fb6181f', 'Charlie Synthetic', 'sent', 'email', ...sent(1_798_786_922)],
      ['req-43e6e6c4', 'Delta Synthetic', 'bounced', 'email'],
      ['req-250c59fc', 'Echo Synthetic', 'draft', 'email'],
    ],
    queued: [['req-a2397f32', 'answer-wants_id']],
  },
  'v1231-oklahoma': {
    requests: [
      ['req-c8f18fd0', 'Alpha Synthetic', 'sent', 'email', 1_798_859_229, 1_798_772_840],
      ['req-5bea6c25', 'Bravo Synthetic', 'answered', 'email', 1_798_859_231, 1_802_747_231],
      ['req-93f971ad', 'Charlie Synthetic', 'sent', 'email', 1_798_859_233, 1_802_747_233],
      ['req-94e4dd1a', 'Delta Synthetic', 'form', 'form', 1_798_859_235, 1_802_747_235],
      ['req-26dfe779', 'Echo Synthetic', 'done', 'email', 1_798_859_237, 1_802_747_237],
      ['req-ae9b5182', 'Foxtrot Synthetic', 'draft', 'email'],
    ],
    queued: [
      ['req-5bea6c25', 'answer-wants_id'],
      ['req-c8f18fd0', 'reminder'],
    ],
  },
  v0101: {
    requests: [
      ['req-c8f18fd0', 'Alpha Synthetic', 'sent', 'email', 1_798_859_229, 1_798_772_840],
      ['req-5bea6c25', 'Bravo Synthetic', 'answered', 'email', 1_798_859_231, 1_802_747_231],
      ['req-93f971ad', 'Charlie Synthetic', 'answered', 'email', 1_798_859_233, 1_802_747_233],
      ['req-94e4dd1a', 'Delta Synthetic', 'form', 'form', 1_798_859_235, 1_802_747_235],
      ['req-26dfe779', 'Echo Synthetic', 'done', 'email', 1_798_859_237, 1_802_747_237],
      ['req-ae9b5182', 'Foxtrot Synthetic', 'sent', 'email', 1_798_859_248, 1_802_747_248],
      ['req-32ba4b5d', 'Golf Synthetic', 'sent', 'email', 1_798_859_250, 1_802_747_250],
      ['req-dfd749fa', 'Hotel Synthetic', 'draft', 'email'],
    ],
    queued: [['req-93f971ad', 'answer-wants_id']],
  },
};

const seconds = (date: Date | undefined): number | undefined =>
  date === undefined ? undefined : date.getTime() / 1000;

/** Upstream writes 0 for "not yet", which the view shows as an absent date. */
const orZero = (date: Date | undefined): number => seconds(date) ?? 0;

/** Where the view holds each request key upstream has been seen to write, back in upstream's form. */
const HELD_AS: Readonly<Record<string, (request: RequestView) => unknown>> = {
  ref: (r) => r.ref,
  broker: (r) => r.brokerKey,
  law: (r) => r.law,
  state: (r) => r.state,
  subject: (r) => r.subject,
  body: (r) => r.body,
  email_body: (r) => r.emailBody,
  sent_at: (r) => orZero(r.sentAt),
  due_at: (r) => orZero(r.dueAt),
  answers: (r) => r.answers,
  draft: (r) => r.draftPath,
  log: (r) => r.log,
  sent_ids: (r) => r.sentIds,
  via: (r) => r.via,
  form_previous: (r) => r.formPrevious,
  bounced_to: (r) => r.bouncedTo,
  their_ref: (r) => r.theirRef,
  reminded: (r) => orZero(r.remindedAt),
  notice_due: (r) => orZero(r.noticeDueAt),
  answered_at: (r) => orZero(r.answeredAt),
  numbers: (r) => r.numbers,
  send_refused: (r) => r.sendRefused,
};

function find(view: UpstreamStateView, ref: string): RequestView {
  const request = view.requests.find((candidate) => candidate.ref === ref);
  if (!request) throw new Error(`the view has no request ${ref}`);
  return request;
}

/** A small synthetic state with one request, changed by `request`. */
function stateWith(request: Record<string, unknown>, rest: Record<string, unknown> = {}): string {
  return JSON.stringify({
    brokers: { 'ca-1': { name: 'Example Broker' } },
    requests: { 'req-1': { ref: 'req-1', broker: 'ca-1', state: 'sent', ...request } },
    ...rest,
  });
}

const only = (text: string): RequestView => find(parseUpstreamState(text), 'req-1');

describe('[state-contract] every recorded upstream state', () => {
  it('has an expected view here for each fixture folder', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(fixtureNames());
  });

  it.each(Object.entries(EXPECTED))(
    'reads the requests, states, via, dates and queued mail of %s',
    (name, expected) => {
      const view = parseUpstreamState(fixtureText(name));

      expect(
        view.requests.map((r) => [
          r.ref,
          r.brokerName,
          r.state,
          r.via,
          seconds(r.sentAt),
          seconds(r.dueAt),
        ]),
      ).toEqual(
        expected.requests.map(([ref, broker, state, via, sentAt, dueAt]) => [
          ref,
          broker,
          state,
          via,
          sentAt,
          dueAt,
        ]),
      );
      expect(view.queuedMail.map((mail) => [mail.ref, mail.label])).toEqual(expected.queued);
      const { requests } = parseUpstreamRecord(fixtureText(name));
      expect(requests.filter((r) => r.answer === 'queued').map((r) => r.ref)).toEqual(
        expected.queued.filter(([, label]) => label.startsWith('answer-')).map(([ref]) => ref),
      );
    },
  );

  it.each(fixtureNames())('drops no request key and changes no value in %s', (name) => {
    const view = parseUpstreamState(fixtureText(name));
    const raw = Object.entries(rawFixture(name).requests);

    expect(raw.length).toBeGreaterThan(0);
    for (const [ref, request] of raw) {
      const viewed = find(view, ref);
      for (const [key, value] of Object.entries(request)) {
        const held = HELD_AS[key];
        expect(held, `${name}: request key "${key}" has no place in the view`).toBeDefined();
        expect(held?.(viewed), `${name} ${ref}: ${key}`).toEqual(value);
      }
      expect(viewed.extra, `${name} ${ref}: known keys are not left in extra`).toEqual({});
    }
  });

  it.each(fixtureNames())('drops no queued mail key and changes no value in %s', (name) => {
    const { queuedMail } = parseUpstreamState(fixtureText(name));

    // The view uses upstream's own names here, so each mail must come back exactly as written.
    expect(queuedMail).toEqual(rawFixture(name).mail.map((mail) => ({ ...mail, extra: {} })));
  });

  it('shows the same requests before and after the pinned version loads an older state', () => {
    const before = parseUpstreamState(fixtureText('v1216'));

    expect(before.requests).toHaveLength(3);
    expect(parseUpstreamState(fixtureText('head-after-load-v1216'))).toEqual(before);
  });
});

describe('[status-mapping] states read from upstream', () => {
  const statuses = (name: string): Map<string, ReturnType<typeof mapStatus>> => {
    const { requests } = parseUpstreamRecord(fixtureText(name));
    return new Map(requests.map((request) => [request.ref, statusOf(request)]));
  };
  /** All but the last three is what the reader gives. Upstream does not know those. */
  const statusOf = (request: UpstreamRequest): ReturnType<typeof mapStatus> =>
    mapStatus({
      upstreamState: request.state,
      hasFormSheet: request.via === 'form',
      ownPhoneCompany: request.ownPhoneCompany,
      byHandOnly: false,
      answer: request.answer,
      reminder: request.reminder,
      reminderAfterDays: request.reminderAfterDays,
      remindedAt: request.remindedAt,
      dueAt: request.dueAt,
      regulator: null,
      autopilotSendsIt: false,
      now: new Date('2027-01-05T12:00:00Z'),
    });

  it.each(fixtureNames())('has a place for every request in %s', (name) => {
    const all = [...statuses(name).values()];
    expect(all).not.toEqual([]);
    expect(all.filter(({ kind }) => kind === 'unmapped')).toEqual([]);
  });

  it.each([
    ['req-c6348835', 'needs_you', 'Draft ready'],
    ['req-4c443394', 'needs_you', 'Form needed'],
    ['req-55598c7a', 'needs_you', 'Answer drafted'],
    ['req-a5af62be', 'needs_you', 'Form problem: try again, or find a different way'],
    ['req-74e56030', 'needs_you', 'Answer drafted'],
    ['req-3c050abf', 'waiting_on_broker', 'Sent and waiting'],
    ['req-16723ebb', 'waiting_on_broker', 'Form submitted and waiting'],
    ['req-836017f1', 'waiting_on_broker', 'They say you are opted out. Deletion not confirmed'],
    ['req-32aa334d', 'they_say_resolved', 'They say they hold nothing'],
    ['req-fe49ac91', 'closed', 'Your letter could not be delivered'],
    ['req-9be50a2d', 'needs_escalation', 'Their only form demands ID'],
  ])('gives %s the inputs that make it %s / "%s"', (ref, bucket, label) => {
    expect(statuses('v1228').get(ref)).toMatchObject({ kind: 'mapped', bucket, label });
  });

  it('says how long we wait for each request that waits', () => {
    const notes = fixtureNames().flatMap((name) =>
      [...statuses(name).values()].flatMap((status) =>
        status.kind === 'mapped' && status.bucket === 'waiting_on_broker'
          ? [[name, status.note]]
          : [],
      ),
    );
    const inOklahoma = (name: string | undefined): boolean =>
      ['v1231-oklahoma', 'v0101'].includes(name ?? '');
    // One has its reminder already.
    const before = notes.filter(([, note]) => note?.startsWith('The reminder has gone.') !== true);
    expect([notes.length, before.length]).toEqual([20, 19]);
    for (const [name, note] of before) {
      expect(note).toBe(`We wait ${inOklahoma(name) ? '45' : '30'} days before a reminder.`);
    }
  });

  it('puts an answer that waits after an opt-out in front of the person', () => {
    const state = JSON.parse(fixtureText('v1228')) as {
      requests: Record<string, Record<string, unknown>>;
    };
    // The one whose answer waits. Then the broker reports the opt-out, as in the live tests.
    Object.assign(state.requests['req-55598c7a'] ?? {}, { state: 'suppressed' });
    const request = parseUpstreamRecord(JSON.stringify(state)).requests.find(
      ({ ref }) => ref === 'req-55598c7a',
    );
    if (request === undefined) throw new Error('Expected the request');
    expect(statusOf(request)).toMatchObject({ bucket: 'needs_you', label: 'Answer drafted' });
  });
});

describe('[read-state-defensively] parseUpstreamState', () => {
  it('keeps an unknown request key without disturbing the known ones', () => {
    const request = only(stateWith({ brand_new: { nested: [1] } }, { also_new: true }));

    expect(request.state).toBe('sent');
    expect(request.extra).toEqual({ brand_new: { nested: [1] } });
  });

  it('keeps an unknown request key even when it is called __proto__', () => {
    const text = stateWith({}).replace('"state"', '"__proto__":{"a":1},"state"');

    expect(Object.entries(only(text).extra)).toEqual([['__proto__', { a: 1 }]]);
  });

  it('reads a request that has only its broker and state', () => {
    const request = only(JSON.stringify({ requests: { 'req-1': { broker: 'b', state: 'sent' } } }));

    expect(request).toEqual({
      ref: 'req-1',
      brokerKey: 'b',
      brokerName: 'b',
      state: 'sent',
      via: 'email',
      answers: [],
      log: [],
      sentIds: [],
      numbers: [],
      sendRefused: false,
      hasFormSheet: false,
      extra: {},
    });
  });

  it('keeps a value of an unexpected type in extra instead of guessing', () => {
    const odd = { sent_at: 'yesterday', due_at: 1e300, answers: 'wants_id', via: 'post', law: 7 };
    const request = only(stateWith(odd));

    expect(request.extra).toEqual(odd);
    expect(request.via).toBe('unknown');
    expect(request.answers).toEqual([]);
    expect(request).not.toHaveProperty('sentAt');
    expect(request).not.toHaveProperty('dueAt');
  });

  it('keeps unknown and unexpected values of queued mail in extra', () => {
    const mail = [{ ref: 'req-1', label: 'reminder', brand_new: 1, body: 7 }];

    expect(parseUpstreamState(stateWith({}, { mail })).queuedMail).toEqual([
      { ref: 'req-1', label: 'reminder', extra: { brand_new: 1, body: 7 } },
    ]);
  });

  it('reads the reminder and refusal marks the fixtures do not contain', () => {
    const request = only(stateWith({ reminded: MARKED, send_refused: true }));

    expect(seconds(request.remindedAt)).toBe(MARKED);
    expect(request.sendRefused).toBe(true);
    expect(request.extra).toEqual({});
  });

  it('reads a state with no requests yet', () => {
    expect(parseUpstreamState('{"profile": null}')).toEqual({ requests: [], queuedMail: [] });
  });

  it.each([
    ['an empty file', ''],
    ['a file cut short', '{"requests": {"req-1": {"body": "Dear Example Person'],
    ['a list', '[]'],
    ['requests that are not a map', '{"requests": []}'],
    ['requests that are null', '{"requests": null}'],
    ['a mail queue that is null', '{"mail": null}'],
    ['a request that is not a record', '{"requests": {"req-1": null}}'],
    ['a request with no state', '{"requests": {"req-1": {"broker": "b"}}}'],
    ['a mail queue that is not a list', '{"mail": {}}'],
    ['queued mail with no label', '{"mail": [{"ref": "req-1"}]}'],
  ])('refuses %s rather than showing less than there is', (_what, text) => {
    expect(() => parseUpstreamState(text)).toThrow(DamagedStateError);
  });

  it('does not quote the damaged file, which holds personal data', () => {
    let error: unknown;
    try {
      parseUpstreamState('Example Person');
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(DamagedStateError);
    expect(String(error)).not.toContain('Example');
    expect(error).not.toHaveProperty('cause');
  });
});
