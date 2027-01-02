import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Meaning } from '../replies/meaning.js';
import type { KeptBackReason } from '../requests/kept-back.js';
import type { NoLongerHandled } from '../requests/no-longer-handled.js';
import {
  BUCKET_NAMES,
  DAYS_AFTER_REMINDER,
  mapStatus,
  REPLY_TO_READ,
  type AnswerProgress,
  type ReminderProgress,
  type RequestFacts,
  type StatusInput,
} from './status-mapping.js';

/** Everything that can be known of a request, as the read model passes it for every one. */
interface Facts {
  readonly upstreamState: string;
  readonly hasFormSheet: boolean;
  readonly ownPhoneCompany: boolean;
  readonly byHandOnly: boolean;
  readonly answer: AnswerProgress;
  readonly reminder: ReminderProgress | 'kept_back';
  readonly keptBackBecause: KeptBackReason;
  readonly isOwner: boolean;
  readonly dueAt: Date | undefined;
  readonly reminderAfterDays: number | undefined;
  readonly regulator: string | null;
  readonly autopilotSendsIt: boolean;
  readonly remindedAt: Date | undefined;
  readonly now: Date;
}

const REGULATOR = 'the Example Privacy Commissioner';
const DAY = 86_400_000;
// The clocks change within 14 days of this in Sydney, Auckland and London, but not in New York.
const REMINDED_AT = new Date('2027-03-25T09:30:00Z');
const later = (milliseconds: number): Date => new Date(REMINDED_AT.getTime() + milliseconds);
const base: Facts = {
  upstreamState: 'sent',
  hasFormSheet: false,
  ownPhoneCompany: false,
  byHandOnly: false,
  answer: 'not_sent',
  reminder: 'not_written',
  keptBackBecause: 'left-out',
  isOwner: true,
  dueAt: undefined,
  reminderAfterDays: 30,
  regulator: REGULATOR,
  autopilotSendsIt: false,
  remindedAt: undefined,
  now: later(0),
};
const WAIT = 'We wait 30 days before a reminder.';
/** Every value there is. Fails to compile when one is missing. */
const keys = <K extends string>(all: Readonly<Record<K, true>>): K[] => Object.keys(all) as K[];
const ANSWERS = keys<AnswerProgress>({
  queued: true,
  sent: true,
  set_aside: true,
  not_sent: true,
  unknown: true,
});
const REMINDERS = keys<Facts['reminder']>({
  kept_back: true,
  not_written: true,
  queued: true,
  sent: true,
  never_went: true,
  none: true,
  no_further: true,
  unknown: true,
});
const REMINDER_WAITS = 'A reminder is written and waits to be sent.';
const REMINDER_NEEDS_YOU = `${REMINDER_WAITS} You have to approve it first.`;
const REMINDER_BY_HAND =
  'A reminder is written. This one does not go by itself: you have to send it yourself.';
const ANSWER_BY_HAND = 'This answer does not go by itself: you have to send it yourself.';
const COMPLAIN = `The reminder went more than 14 days ago. You can complain to ${REGULATOR}.`;

describe('[status-mapping] mapStatus', () => {
  it.each([
    ['draft', false, 'needs_you', 'Draft ready'],
    ['draft', true, 'needs_you', 'Form needed'],
    ['form', false, 'needs_you', 'Form needed'],
    ['form_blocked', true, 'needs_you', 'Form problem: try again, or find a different way'],
    ['form_followup', true, 'needs_you', 'Answer drafted'],
    ['done', false, 'they_say_resolved', 'They say deleted'],
    ['no_record', false, 'they_say_resolved', 'They say they hold nothing'],
    ['refused', false, 'needs_escalation', 'Refused twice'],
    ['id_wall', true, 'needs_escalation', 'Their only form demands ID'],
    ['bounced', false, 'closed', 'Your letter could not be delivered'],
  ] as const)(
    'maps %s (form sheet: %s) to %s / %s',
    (upstreamState, hasFormSheet, bucket, label) => {
      expect(mapStatus({ ...base, upstreamState, hasFormSheet })).toEqual({
        kind: 'mapped',
        bucket,
        label,
      });
    },
  );

  it.each([
    ['sent', false, 'Sent and waiting'],
    ['acknowledged', false, 'Sent and waiting'],
    ['sent', true, 'Form submitted and waiting'],
    ['acknowledged', true, 'Form submitted and waiting'],
  ])('maps %s (form sheet: %s) to waiting on the broker / %s', (upstreamState, form, label) => {
    expect(mapStatus({ ...base, upstreamState, hasFormSheet: form })).toEqual({
      kind: 'mapped',
      bucket: 'waiting_on_broker',
      label,
      note: WAIT,
    });
  });

  it.each([
    ['queued', 'needs_you', 'Answer drafted', undefined],
    ['sent', 'waiting_on_broker', 'Answer sent and waiting', WAIT],
    ['set_aside', 'waiting_on_broker', 'Answer set aside', `The answer was not sent. ${WAIT}`],
    [
      'not_sent',
      'needs_you',
      'Answer not sent',
      'The company asked for something, and no answer went from here.',
    ],
    [
      'unknown',
      'needs_you',
      'Answer may not have gone',
      'The company asked for something, and we cannot tell whether an answer went.',
    ],
  ] as const)('shows an answered request by what became of the answer: %s', (answer, ...shown) => {
    const [bucket, label, note] = shown;
    expect(mapStatus({ ...base, upstreamState: 'answered', answer })).toEqual({
      kind: 'mapped',
      bucket,
      label,
      ...(note === undefined ? {} : { note }),
    });
  });

  it.each([true, false])(
    "takes an opt-out from the person's own phone company as all that was asked (form sheet: %s)",
    (hasFormSheet) => {
      expect(
        mapStatus({ ...base, upstreamState: 'suppressed', ownPhoneCompany: true, hasFormSheet }),
      ).toEqual({
        kind: 'mapped',
        bucket: 'they_say_resolved',
        label: 'They say you are opted out',
      });
    },
  );

  it('settles an opt-out through a form as upstream does, but says that deletion is open', () => {
    expect(mapStatus({ ...base, upstreamState: 'suppressed', hasFormSheet: true })).toEqual({
      kind: 'mapped',
      bucket: 'they_say_resolved',
      label: 'They say you are opted out. Deletion not confirmed',
    });
  });

  it('keeps waiting for a deletion when a broker that got a letter reports an opt-out', () => {
    expect(mapStatus({ ...base, upstreamState: 'suppressed' })).toEqual({
      kind: 'mapped',
      bucket: 'waiting_on_broker',
      label: 'They say you are opted out. Deletion not confirmed',
      note: WAIT,
    });
  });

  it.each([
    ['a letter', {}],
    ['a form', { hasFormSheet: true }],
    ["the person's own phone company", { ownPhoneCompany: true }],
  ])('needs the person when an answer waits after an opt-out: %s', (_name, input) => {
    const waiting = { ...base, ...input, upstreamState: 'suppressed', answer: 'queued' } as const;
    const shown = {
      kind: 'mapped',
      bucket: 'needs_you',
      label: 'Answer drafted',
      note: 'So far they say only that you are opted out.',
    };
    expect(mapStatus(waiting)).toEqual(shown);
    // The next send takes both, and the answer is the one to look at.
    const both = { ...waiting, reminder: 'queued', autopilotSendsIt: false } as const;
    expect(mapStatus(both)).toEqual(shown);
    expect(mapStatus({ ...both, autopilotSendsIt: true })).toEqual(shown);
  });

  it.each([true, false])(
    'does not read the phone company\'s "done" as deleted, because the account stays (form sheet: %s)',
    (hasFormSheet) => {
      expect(
        mapStatus({ ...base, upstreamState: 'done', ownPhoneCompany: true, hasFormSheet }),
      ).toEqual({ kind: 'mapped', bucket: 'they_say_resolved', label: 'They say it is done' });
    },
  );

  it('reports a state it does not know as unmapped', () => {
    expect(mapStatus({ ...base, upstreamState: 'something_new' })).toEqual({
      kind: 'unmapped',
      upstreamState: 'something_new',
    });
  });
});

/** Every way to wait on the broker, and what its note says before anything about the reminder. */
const WAITING: readonly (readonly [string, Partial<Facts>, string])[] = [
  ['sent', { upstreamState: 'sent' }, ''],
  ['a submitted form', { upstreamState: 'sent', hasFormSheet: true }, ''],
  ['acknowledged', { upstreamState: 'acknowledged' }, ''],
  ['an answer that went', { upstreamState: 'answered', answer: 'sent' }, ''],
  [
    'an answer set aside',
    { upstreamState: 'answered', answer: 'set_aside' },
    'The answer was not sent. ',
  ],
  ['an opt-out', { upstreamState: 'suppressed' }, 'So far they say only that you are opted out. '],
];

describe('[status-mapping] a reminder that waits to be sent', () => {
  const queued: Facts = { ...base, reminder: 'queued', remindedAt: REMINDED_AT };

  it.each(WAITING)('needs the person: %s', (_name, input, before) => {
    expect(mapStatus({ ...queued, ...input })).toEqual({
      kind: 'mapped',
      bucket: 'needs_you',
      label: 'Reminder ready',
      note: `${before}${REMINDER_NEEDS_YOU}`,
    });
  });

  it.each(WAITING)('stays with the broker when autopilot sends it: %s', (_name, input) => {
    const status = mapStatus({ ...queued, ...input, autopilotSendsIt: true });
    expect(status).toMatchObject({
      bucket: 'waiting_on_broker',
      note: expect.stringContaining(REMINDER_WAITS) as string,
    });
    expect(status).not.toMatchObject({ note: expect.stringContaining('approve') as string });
    // The rest of what is known about the request is the same as before the reminder was written.
    const { label } = mapStatus({ ...base, ...input }) as { label: string };
    expect(status).toMatchObject({ label });
  });

  it('asks for the answer first when both wait, because approving sends both', () => {
    const both = { ...queued, upstreamState: 'answered', answer: 'queued' } as const;
    expect(mapStatus(both)).toMatchObject({ bucket: 'needs_you', label: 'Answer drafted' });
  });

  it.each([
    ['not_sent', 'Answer not sent', 'and no answer went from here.'],
    ['unknown', 'Answer may not have gone', 'and we cannot tell whether an answer went.'],
  ] as const)('is mentioned beside an answer that is "%s"', (answer, label, end) => {
    const both = { ...queued, upstreamState: 'answered', answer } as const;
    const note = `The company asked for something, ${end}`;
    const shown = { kind: 'mapped', bucket: 'needs_you', label };
    expect(mapStatus(both)).toEqual({ ...shown, note: `${note} ${REMINDER_NEEDS_YOU}` });
    expect(mapStatus({ ...both, autopilotSendsIt: true })).toEqual({
      ...shown,
      note: `${note} ${REMINDER_WAITS}`,
    });
  });

  it('counts no days while it waits, however long ago it was written', () => {
    expect(mapStatus({ ...queued, now: later(100 * DAY) })).toMatchObject({
      bucket: 'needs_you',
      label: 'Reminder ready',
    });
  });
});

describe('[status-labels] the words of the approved screens', () => {
  it('name the groups of requests', () => {
    expect(BUCKET_NAMES).toEqual({
      needs_you: 'Needs you',
      waiting_on_broker: 'Waiting for them',
      they_say_resolved: 'They say resolved',
      needs_escalation: 'You can complain',
      closed: 'Closed',
    });
  });

  it('name a request whose reply waits to be read', () => {
    expect(REPLY_TO_READ).toBe('Reply to read');
  });
});

describe('[status-mapping] a broker whose letters go by hand only', () => {
  const byHand: Facts = { ...base, byHandOnly: true };
  // Autopilot sends nothing to such a broker, whatever the caller says about it.
  const autopilot = [true, false];
  const mailed = WAITING.filter(([, { hasFormSheet }]) => hasFormSheet !== true);

  it.each(mailed)('says that the person sends the reminder: %s', (_name, input, before) => {
    for (const autopilotSendsIt of autopilot) {
      const queued: Facts = { ...byHand, ...input, reminder: 'queued', autopilotSendsIt };
      expect(mapStatus(queued)).toEqual({
        kind: 'mapped',
        bucket: 'needs_you',
        label: 'Reminder ready',
        note: `${before}${REMINDER_BY_HAND}`,
      });
    }
  });

  it.each([
    ['not_sent', 'Answer not sent', 'and no answer went from here.'],
    ['unknown', 'Answer may not have gone', 'and we cannot tell whether an answer went.'],
  ] as const)('says it of a reminder beside an answer that is "%s"', (answer, label, end) => {
    for (const autopilotSendsIt of autopilot) {
      const both = { ...byHand, upstreamState: 'answered', answer, autopilotSendsIt } as const;
      expect(mapStatus({ ...both, reminder: 'queued' })).toEqual({
        kind: 'mapped',
        bucket: 'needs_you',
        label,
        note: `The company asked for something, ${end} ${REMINDER_BY_HAND}`,
      });
    }
  });

  it.each([
    ['answered', false, ANSWER_BY_HAND],
    ['form_followup', true, ANSWER_BY_HAND],
    ['suppressed', false, `So far they say only that you are opted out. ${ANSWER_BY_HAND}`],
  ])('says that the person sends the answer: %s', (upstreamState, hasFormSheet, note) => {
    const waiting: Facts = { ...byHand, upstreamState, hasFormSheet, answer: 'queued' };
    const shown = { kind: 'mapped', bucket: 'needs_you', label: 'Answer drafted', note };
    expect(mapStatus(waiting)).toEqual(shown);
    // The answer is the one to look at first.
    expect(mapStatus({ ...waiting, reminder: 'queued' })).toEqual(shown);
  });

  it.each([
    [
      'draft',
      'needs_you',
      'Draft ready',
      'This letter does not go by itself: you have to send it yourself.',
    ],
    [
      'refused',
      'needs_escalation',
      'Refused twice',
      'A final notice is written. This one does not go by itself: you have to send it yourself.',
    ],
  ])('says that the person sends the letter of a request in %s', (upstreamState, ...shown) => {
    const [bucket, label, note] = shown;
    expect(mapStatus({ ...byHand, upstreamState })).toEqual({
      kind: 'mapped',
      bucket,
      label,
      note,
    });
  });

  it('says nothing of a final notice where the letter that waits is another one', () => {
    const refused: Facts = { ...byHand, upstreamState: 'refused' };
    for (const other of [{ answer: 'queued' }, { reminder: 'queued' }] as const) {
      expect(mapStatus({ ...refused, ...other })).toEqual({
        kind: 'mapped',
        bucket: 'needs_escalation',
        label: 'Refused twice',
      });
    }
  });

  it('says nothing of a letter where the request goes through a form', () => {
    expect(mapStatus({ ...byHand, upstreamState: 'draft', hasFormSheet: true })).toEqual({
      kind: 'mapped',
      bucket: 'needs_you',
      label: 'Form needed',
    });
  });

  it('says nothing of sending while neither waits', () => {
    const states = ['sent', 'acknowledged', 'answered', 'suppressed', 'form_followup', 'done'];
    for (const upstreamState of states) {
      for (const answer of ANSWERS.filter((it) => it !== 'queued')) {
        for (const reminder of REMINDERS.filter((it) => it !== 'queued')) {
          const facts: Facts = { ...base, upstreamState, answer, reminder };
          expect(mapStatus({ ...facts, byHandOnly: true })).toEqual(mapStatus(facts));
        }
      }
    }
  });

  it('cannot be left out', () => {
    expectTypeOf<Omit<Facts, 'byHandOnly'>>().not.toExtend<StatusInput>();
  });
});

describe('[status-mapping] a reminder that the app keeps back', () => {
  const DUE_AT = new Date('2026-11-20T08:00:00Z');
  const afterDue = (days: number, more = 0) => new Date(DUE_AT.getTime() + days * DAY + more);
  const keptBack = (more: Partial<Facts> = {}): Facts => ({
    ...base,
    reminder: 'kept_back',
    dueAt: DUE_AT,
    now: afterDue(1),
    ...more,
  });
  const NOTES = {
    'left-out': 'You set the reminder aside. None goes to this company until you undo that.',
    unclear:
      'We cannot tell any more whether you set the reminder aside. So none goes to this company until you say that it may.',
  } as const;
  const COMPLAIN_WITHOUT = `No reminder went to this company. You can complain to ${REGULATOR}.`;

  it.each(WAITING)('says why none goes, and that it stays so: %s', (_name, input, before) => {
    const { bucket, label } = mapStatus({ ...base, ...input }) as { bucket: string; label: string };
    // What is said of an opt-out is in its label while the request waits.
    const known = input.upstreamState === 'suppressed' ? '' : before;
    for (const keptBackBecause of ['left-out', 'unclear'] as const) {
      expect(mapStatus(keptBack({ ...input, keptBackBecause }))).toEqual({
        kind: 'mapped',
        bucket,
        label,
        note: `${known}${NOTES[keptBackBecause]}`,
      });
    }
  });

  it('does not tell a helper that they did it, or that they can undo it', () => {
    for (const [keptBackBecause, note] of [
      ['left-out', 'The reminder was set aside. Only the owner of these requests can undo that.'],
      [
        'unclear',
        'We cannot tell any more whether the reminder was set aside. So none goes to this company until the owner of these requests says that it may.',
      ],
    ] as const) {
      expect(mapStatus(keptBack({ keptBackBecause, isOwner: false }))).toMatchObject({ note });
    }
  });

  it.each(WAITING)(
    'names the regulator 14 days after it was due, and not before: %s',
    (_name, input, before) => {
      expect(mapStatus(keptBack({ ...input, now: afterDue(14) }))).toMatchObject({
        bucket: 'waiting_on_broker',
      });
      expect(mapStatus(keptBack({ ...input, now: afterDue(14, 1000) }))).toEqual({
        kind: 'mapped',
        bucket: 'needs_escalation',
        label: 'No result, and no reminder went',
        note: `${before}${COMPLAIN_WITHOUT}`,
      });
    },
  );

  it('names nobody without a regulator or a date, or while an answer waits', () => {
    const late = afterDue(400);
    for (const without of [{ regulator: null }, { dueAt: undefined }]) {
      const shown = mapStatus(keptBack({ ...without, now: late }));
      expect(shown).toMatchObject({ bucket: 'waiting_on_broker', note: NOTES['left-out'] });
    }
    const drafted = keptBack({ upstreamState: 'answered', answer: 'queued', now: late });
    expect(mapStatus(drafted)).toEqual({
      kind: 'mapped',
      bucket: 'needs_you',
      label: 'Answer drafted',
    });
  });
});

describe('[status-mapping] a reminder that is not there yet although it is due', () => {
  const DUE_AT = new Date('2026-11-20T08:00:00Z');
  const due = (days: number, more: Partial<Facts> = {}): Facts => ({
    ...base,
    dueAt: DUE_AT,
    now: new Date(DUE_AT.getTime() + days * DAY + 1000),
    ...more,
  });
  const COMPLAIN = `No reminder went to this company. You can complain to ${REGULATOR}.`;
  const COMES = 'A reminder is written the next time Unlisted looks for what is due.';

  it.each(WAITING)(
    'says no more that we wait once the time is over: %s',
    (_name, input, before) => {
      const { bucket, label } = mapStatus({ ...base, ...input }) as {
        bucket: string;
        label: string;
      };
      const known = input.upstreamState === 'suppressed' ? '' : before;
      const shown = { kind: 'mapped', bucket, label };
      expect(mapStatus(due(-1, input))).toEqual({ ...shown, note: `${known}${WAIT}` });
      for (const more of [input, { ...input, now: new Date(DUE_AT.getTime() + 14 * DAY) }]) {
        expect(mapStatus(due(0, more))).toEqual({
          ...shown,
          note: `${known}The time before a reminder is over. ${COMES}`,
        });
      }
    },
  );

  it.each(WAITING)('names the regulator 14 days after that: %s', (_name, input, before) => {
    expect(mapStatus(due(14, input))).toEqual({
      kind: 'mapped',
      bucket: 'needs_escalation',
      label: 'No result, and no reminder went',
      note: `${before}${COMPLAIN} ${COMES}`,
    });
  });

  it('still names the regulator while it is written and waits', () => {
    const queued = { reminder: 'queued' } as const;
    const WAITS = 'A reminder is written and waits to be sent. You have to approve it first.';
    const ready = { kind: 'mapped', bucket: 'needs_you', label: 'Reminder ready' };
    expect(mapStatus(due(13, queued))).toEqual({ ...ready, note: WAITS });
    expect(mapStatus(due(14, queued))).toEqual({ ...ready, note: `${WAITS} ${COMPLAIN}` });
    expect(
      mapStatus(due(14, { ...queued, upstreamState: 'answered', answer: 'unknown' })),
    ).toMatchObject({ note: expect.stringContaining(`${WAITS} ${COMPLAIN}`) as string });
  });

  it('names nobody without a regulator or a date', () => {
    expect(mapStatus(due(400, { regulator: null }))).toMatchObject({
      bucket: 'waiting_on_broker',
      note: `The time before a reminder is over. ${COMES}`,
    });
    expect(mapStatus(due(400, { dueAt: undefined }))).toMatchObject({ note: WAIT });
  });
});

describe('[status-mapping] a reminder that never went', () => {
  const stuck: Facts = { ...base, reminder: 'never_went', remindedAt: REMINDED_AT };
  const over = later(DAYS_AFTER_REMINDER * DAY + 1000);
  const COMPLAIN_WITHOUT = `No reminder went to this company. You can complain to ${REGULATOR}.`;

  it.each(WAITING)('names the regulator once its 14 days are over: %s', (_name, input, before) => {
    expect(mapStatus({ ...stuck, ...input, now: over })).toEqual({
      kind: 'mapped',
      bucket: 'needs_escalation',
      label: 'No result, and no reminder went',
      note: `${before}${COMPLAIN_WITHOUT}`,
    });
  });

  it.each([
    ['not_sent', 'Answer not sent', 'and no answer went from here.'],
    ['unknown', 'Answer may not have gone', 'and we cannot tell whether an answer went.'],
  ] as const)('stays with the person, and says both: answer "%s"', (answer, label, end) => {
    const mine: Facts = { ...stuck, upstreamState: 'answered', answer };
    const note = `The company asked for something, ${end}`;
    const shown = { kind: 'mapped', bucket: 'needs_you', label };
    expect(mapStatus({ ...mine, now: over })).toEqual({
      ...shown,
      note: `${note} ${COMPLAIN_WITHOUT}`,
    });
    expect(mapStatus({ ...mine, now: later(14 * DAY) })).toEqual({ ...shown, note });
  });

  it.each([
    ['at exactly 14 days', { now: later(14 * DAY) }],
    ['without a date', { remindedAt: undefined, now: over }],
    ['in a place without a regulator', { regulator: null, now: over }],
  ])('goes on waiting, and says that none will go, %s', (_name, more) => {
    expect(mapStatus({ ...stuck, ...more })).toEqual({
      kind: 'mapped',
      bucket: 'waiting_on_broker',
      label: 'Sent and waiting',
      note: 'No reminder will go to this company.',
    });
  });

  it('names nobody while an answer waits to go', () => {
    const waits: Facts = { ...stuck, upstreamState: 'answered', answer: 'queued', now: over };
    expect(mapStatus(waits)).toMatchObject({ bucket: 'needs_you', label: 'Answer drafted' });
  });

  // Upstream names nobody there. A company that was skipped or is off the list has `none`.
  it('stays where it is when the company was skipped or is off the list', () => {
    const gone: Facts = { ...stuck, reminder: 'none', now: over };
    expect(mapStatus(gone)).toMatchObject({
      bucket: 'waiting_on_broker',
      note: 'No reminder will go to this company.',
    });
  });
});

describe('[status-mapping] a reminder that went', () => {
  const reminded: Facts = { ...base, reminder: 'sent', remindedAt: REMINDED_AT };
  const over = later(DAYS_AFTER_REMINDER * DAY + 1000);

  it.each(WAITING)(
    'needs escalation after 14 days without a result: %s',
    (_name, input, before) => {
      expect(mapStatus({ ...reminded, ...input, now: over })).toEqual({
        kind: 'mapped',
        bucket: 'needs_escalation',
        label: 'No result after the reminder',
        note: `${before}${COMPLAIN}`,
      });
    },
  );

  // Upstream counts 14 times 24 hours, so the answer is the same in every time zone.
  it.each([
    ['at once', later(0), 'waiting_on_broker'],
    ['after 13 days', later(13 * DAY), 'waiting_on_broker'],
    ['a second before 14 days', later(14 * DAY - 1000), 'waiting_on_broker'],
    ['after exactly 14 days', later(14 * DAY), 'waiting_on_broker'],
    ['a second after 14 days', later(14 * DAY + 1000), 'needs_escalation'],
    ['at a clock that stands before the reminder', later(-20 * DAY), 'waiting_on_broker'],
  ])('is at the right place %s', (_name, now, bucket) => {
    expect(mapStatus({ ...reminded, now })).toMatchObject({ bucket });
  });

  it.each([
    ['is missing', undefined],
    ['cannot be read', new Date(Number.NaN)],
  ])('keeps waiting when the date of the reminder %s', (_name, remindedAt) => {
    expect(mapStatus({ ...reminded, remindedAt, now: over })).toMatchObject({
      bucket: 'waiting_on_broker',
      label: 'Sent and waiting',
    });
  });

  it.each(WAITING)('stays where it is when the place has no regulator: %s', (_name, input) => {
    const status = mapStatus({ ...reminded, ...input, regulator: null, now: over });
    expect(status).toMatchObject({
      bucket: 'waiting_on_broker',
      note: expect.stringContaining('We have no regulator to name for this place.') as string,
    });
  });

  it.each(['not_written', 'none', 'no_further', 'unknown'] as const)(
    'does not count the days of a reminder that is "%s"',
    (reminder) => {
      const facts: Facts = { ...reminded, reminder, now: over };
      expect(mapStatus(facts)).toMatchObject({ bucket: 'waiting_on_broker' });
    },
  );

  it.each([
    ...['draft', 'form', 'form_blocked', 'form_followup', 'done', 'no_record', 'refused'],
    ...['id_wall', 'bounced'],
  ])('gives way to what the broker did afterwards: %s', (upstreamState) => {
    expect(mapStatus({ ...reminded, upstreamState, now: over })).toEqual(
      mapStatus({ ...base, upstreamState }),
    );
  });

  it('gives way to an opt-out that settles the request', () => {
    const optedOut = { ...reminded, upstreamState: 'suppressed', now: over };
    for (const settled of [{ hasFormSheet: true }, { ownPhoneCompany: true }]) {
      expect(mapStatus({ ...optedOut, ...settled })).toMatchObject({ bucket: 'they_say_resolved' });
    }
  });

  it('names nobody while an answer still waits to go', () => {
    const waiting = { ...reminded, answer: 'queued', now: over } as const;
    expect(mapStatus({ ...waiting, upstreamState: 'answered' })).toEqual({
      kind: 'mapped',
      bucket: 'needs_you',
      label: 'Answer drafted',
    });
    expect(mapStatus({ ...waiting, upstreamState: 'suppressed' })).toEqual({
      kind: 'mapped',
      bucket: 'needs_you',
      label: 'Answer drafted',
      note: 'So far they say only that you are opted out.',
    });
  });

  it('cannot be mapped without the date and the time now, nor a waiting one without autopilot', () => {
    expectTypeOf<Facts>().toExtend<StatusInput>();
    expectTypeOf<RequestFacts & { reminder: 'sent' }>().not.toExtend<StatusInput>();
    expectTypeOf<RequestFacts & { reminder: 'sent'; now: Date }>().not.toExtend<StatusInput>();
    expectTypeOf<RequestFacts & { reminder: 'queued' }>().not.toExtend<StatusInput>();
  });

  it.each([
    ['not_sent', 'Answer not sent', 'and no answer went from here.'],
    ['unknown', 'Answer may not have gone', 'and we cannot tell whether an answer went.'],
  ] as const)('asks for the answer first when it is "%s", and says who to complain to', (...is) => {
    const [answer, label, end] = is;
    const unanswered = { ...reminded, upstreamState: 'answered', answer } as const;
    const note = `The company asked for something, ${end}`;
    const shown = { kind: 'mapped', bucket: 'needs_you', label };
    expect(mapStatus({ ...unanswered, now: later(DAY) })).toEqual({ ...shown, note });
    expect(mapStatus({ ...unanswered, now: over })).toEqual({
      ...shown,
      note: `${note} ${COMPLAIN}`,
    });
  });
});

describe('[honest-wording] mapStatus', () => {
  const note = (input: Partial<Facts>): string | undefined => {
    const status = mapStatus({ ...base, ...input });
    return status.kind === 'mapped' ? status.note : undefined;
  };

  it.each([30, 45, 52])('says how long we wait before a reminder: %i days', (reminderAfterDays) => {
    expect(note({ reminderAfterDays })).toBe(
      `We wait ${String(reminderAfterDays)} days before a reminder.`,
    );
  });

  it('does not say that a reminder has gone while it waits to be sent', () => {
    expect(note({ reminder: 'queued', autopilotSendsIt: true })).toBe(REMINDER_WAITS);
  });

  it('says that a reminder needs the approval of the person only where it does', () => {
    expect(note({ reminder: 'queued' })).toBe(
      'A reminder is written and waits to be sent. You have to approve it first.',
    );
  });

  it('says what follows the reminder, with a regulator only where there is one', () => {
    expect(note({ reminder: 'sent' })).toBe(
      `The reminder has gone. We wait 14 days after it for a result, then tell you who to complain to: ${REGULATOR}.`,
    );
    expect(note({ reminder: 'sent', regulator: null })).toBe(
      'The reminder has gone. We have no regulator to name for this place.',
    );
  });

  it('says so when no reminder will come, and does not claim that all mail stops', () => {
    expect(note({ reminder: 'none' })).toBe('No reminder will go to this company.');
  });

  it('does not hide that a reminder went when none will follow it', () => {
    expect(note({ reminder: 'no_further' })).toBe('No further reminder will go to this company.');
  });

  it('says so when it cannot tell whether a reminder went', () => {
    expect(note({ reminder: 'unknown' })).toBe('We cannot tell whether a reminder went.');
  });

  it('names no number of days when the request has none', () => {
    expect(note({ reminderAfterDays: undefined })).toBe('We wait before a reminder.');
  });

  const BY_HAND_AND_WHY = [
    [true, 'left-out'],
    [false, 'unclear'],
  ] as const;
  const everything = [
    ...['draft', 'form', 'sent', 'acknowledged', 'answered', 'done', 'no_record', 'refused'],
    ...['bounced', 'suppressed', 'form_blocked', 'form_followup', 'id_wall'],
  ].flatMap((upstreamState) =>
    [true, false].flatMap((hasFormSheet) =>
      [true, false].flatMap((ownPhoneCompany) =>
        ANSWERS.flatMap((answer) =>
          REMINDERS.flatMap((reminder) =>
            [REGULATOR, null].flatMap((regulator) =>
              [true, false].flatMap((autopilotSendsIt) =>
                [later(DAY), later(15 * DAY)].flatMap((now) =>
                  BY_HAND_AND_WHY.map(([byHandOnly, keptBackBecause]): Facts => ({
                    byHandOnly,
                    ...{
                      upstreamState,
                      hasFormSheet,
                      ownPhoneCompany,
                      answer,
                      reminder,
                      regulator,
                    },
                    ...{ autopilotSendsIt, now, remindedAt: REMINDED_AT, reminderAfterDays: 30 },
                    ...{ dueAt: REMINDED_AT, keptBackBecause, isOwner: byHandOnly },
                  })),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  const shown = everything.map((input) => {
    const status = mapStatus(input);
    return {
      input,
      text: status.kind === 'mapped' ? `${status.label}\n${status.note ?? ''}` : 'unmapped',
    };
  });

  it('has words for every known state, whatever else is true of the request', () => {
    expect(shown.filter(({ text }) => text === 'unmapped')).toEqual([]);
  });

  it('never says "deleted" without "they say"', () => {
    const claims = shown.filter(({ text }) => /delet/i.test(text));
    expect(claims).not.toEqual([]);
    for (const { text } of claims) expect(text).toMatch(/^They say /);
  });

  it('never says "deleted" of the person\'s own phone company, which was not asked for it', () => {
    for (const { input, text } of shown.filter(({ input }) => input.ownPhoneCompany)) {
      expect(text, input.upstreamState).not.toMatch(/delet/i);
    }
  });

  it('puts every answer that waits under "Needs you", also after an opt-out', () => {
    const waiting = shown.filter(
      ({ input }) =>
        input.answer === 'queued' && ['answered', 'suppressed'].includes(input.upstreamState),
    );
    expect(waiting).not.toEqual([]);
    for (const { input, text } of waiting) {
      expect(mapStatus(input)).toMatchObject({ bucket: 'needs_you' });
      expect(text).toMatch(/^Answer drafted\n/);
    }
  });

  it('names the regulator to complain to only once the days after the reminder are over', () => {
    const named = shown.filter(({ text }) => text.includes('You can complain to'));
    expect(named).not.toEqual([]);
    for (const { input } of named) {
      expect(['none', 'no_further', 'unknown']).not.toContain(input.reminder);
      expect(input).toMatchObject({ regulator: REGULATOR, now: later(15 * DAY) });
    }
  });

  it('never says that a reminder went of one that did not', () => {
    for (const { input, text } of shown.filter(({ input }) => input.reminder !== 'sent')) {
      expect(text, input.reminder).not.toMatch(
        /the reminder (?:went|has gone)|after the reminder/i,
      );
    }
  });

  it('calls the brokers "companies", as every screen does', () => {
    expect(shown.filter(({ text }) => /broker/i.test(text))).toEqual([]);
  });

  it('never says that a broker holds nothing, only that they say so', () => {
    const claims = shown.filter(({ text }) => /hold nothing/i.test(text));
    expect(claims).not.toEqual([]);
    for (const { text } of claims) expect(text).toMatch(/^They say /);
  });

  it('never calls a form "emailed"', () => {
    for (const { text } of shown.filter(({ input }) => input.hasFormSheet)) {
      expect(text).not.toMatch(/e-?mail/i);
    }
  });

  it('never says that an address does not work, because a mail server can refuse it by its own rules', () => {
    for (const { text } of shown) expect(text).not.toMatch(/address/i);
  });

  it('never calls the waiting time a legal deadline, and never promises a second reminder', () => {
    for (const { input, text } of shown) {
      expect(text).not.toMatch(/legal|deadline|\blaw\b|second|another|next reminder/i);
      if (input.reminder !== 'not_written') expect(text).not.toContain('before a reminder');
    }
  });
});

describe('[reply-classes] [status-mapping] what somebody here said that an answer means', () => {
  const said = (meaning: Meaning, more: Partial<Facts> = {}) =>
    mapStatus({
      ...base,
      ...{ upstreamState: 'answered', reminder: 'kept_back', keptBackBecause: 'said' },
      ...more,
      said: { meaning, who: 'Anna' },
    });

  it('is the status, in their name, and never as the word of the company', () => {
    expect(said('deleted')).toEqual({
      ...{ kind: 'mapped', bucket: 'they_say_resolved' },
      label: 'Anna said: they say it is deleted',
    });
    expect(said('nothing')).toMatchObject({
      bucket: 'they_say_resolved',
      label: 'Anna said: they say they have nothing',
    });
    expect(said('refused')).toMatchObject({
      ...{ bucket: 'needs_escalation', label: 'Anna said: they refuse' },
      note: `You can complain to ${REGULATOR}.`,
    });
    expect(said('refused', { regulator: null })).toMatchObject({
      note: 'We have no regulator to name for this place.',
    });
  });

  it('does not hide an answer that waits to go, and changes nothing where they ask for more', () => {
    const waits = { ...base, upstreamState: 'form_followup', answer: 'queued' } as const;
    const before = mapStatus(waits);
    expect(before).toMatchObject({ bucket: 'needs_you' });
    for (const meaning of ['deleted', 'refused', 'details'] as const) {
      expect(mapStatus({ ...waits, said: { meaning, who: 'You' } })).toEqual(before);
    }
    const went = { ...base, answer: 'sent' } as const;
    expect(mapStatus({ ...went, said: { meaning: 'details', who: 'You' } })).toMatchObject({
      bucket: 'waiting_on_broker',
    });
  });
});

describe('[status-mapping] requests for which the removal tool writes nothing more', () => {
  const given = (why: NoLongerHandled | undefined, more: Partial<Facts> = {}) =>
    mapStatus({ ...base, ...more, noLongerHandled: why });
  const LEFT_OUT = {
    ...{ kind: 'mapped', bucket: 'closed', label: 'Left out' },
    note: 'This company is left out, so nobody has to fill in its form.',
  };
  const OFF_THE_LIST = {
    ...{ kind: 'mapped', bucket: 'closed', label: 'No longer on the list of companies' },
    note: 'The removal tool took this company off its list and sends it nothing more. You can still write to them yourself.',
  };
  const NOT_COVERED = {
    ...{ kind: 'mapped', bucket: 'closed', label: 'No checked way to reach them' },
    note: 'The removal tool has no checked way to reach this company for this place or at the address that it gave, and sends it nothing more. You can still write to them yourself.',
  };
  const FORMS: readonly Partial<Facts>[] = [
    { upstreamState: 'draft', hasFormSheet: true },
    { upstreamState: 'form' },
    // A reminder that is a form.
    { upstreamState: 'form', reminder: 'queued' },
    { upstreamState: 'form_blocked' },
    { upstreamState: 'form_followup' },
  ];
  /** Those that a company settled, and those that only the person can do something about. */
  const RESULTS = ['done', 'no_record', 'suppressed', 'bounced', 'refused', 'id_wall', 'new_state'];

  it('shows a form of a company that is left out under "Closed", and as before once that is undone', () => {
    for (const form of FORMS) {
      expect(given('left-out', form)).toEqual(LEFT_OUT);
      expect(given(undefined, form)).toMatchObject({ bucket: 'needs_you' });
    }
  });

  it('keeps what the removal tool still sends to a company that is left out under "Needs you"', () => {
    for (const facts of [
      { upstreamState: 'draft' },
      { upstreamState: 'answered', answer: 'queued' },
      { upstreamState: 'suppressed', answer: 'queued' },
      { upstreamState: 'form_followup', answer: 'queued' },
    ] as const) {
      const status = given('left-out', facts);
      expect(status).toMatchObject({ bucket: 'needs_you' });
      expect(status).toEqual(given(undefined, facts));
    }
    expect(given('left-out', { upstreamState: 'form', answer: 'queued' })).toMatchObject({
      ...{ bucket: 'needs_you', label: 'Answer drafted' },
    });
  });

  it('goes on waiting for a company that is left out or off the list, which can still answer', () => {
    for (const why of ['left-out', 'off-the-list'] as const) {
      expect(given(why, { reminder: 'none' })).toMatchObject({
        ...{ bucket: 'waiting_on_broker', note: 'No reminder will go to this company.' },
      });
    }
  });

  it('shows a letter or a form for a company off the list under "Closed"', () => {
    for (const facts of [{ upstreamState: 'draft' }, ...FORMS]) {
      expect(given('off-the-list', facts)).toEqual(OFF_THE_LIST);
    }
  });

  it('keeps what a company off the list asked for under "Needs you", and says that no answer goes', () => {
    expect(given('off-the-list', { upstreamState: 'answered' })).toEqual({
      ...{ kind: 'mapped', bucket: 'needs_you', label: 'Answer not sent' },
      note: `The company asked for something, and no answer went from here. ${OFF_THE_LIST.note}`,
    });
  });

  it('shows everything without a result under "Closed" when there is no checked way, whatever waits', () => {
    for (const state of ['draft', 'sent', 'acknowledged', 'answered', 'form', 'form_blocked']) {
      for (const answer of ANSWERS) {
        for (const reminder of REMINDERS) {
          // Too early for a complaint.
          const facts = { upstreamState: state, answer, reminder, remindedAt: REMINDED_AT };
          const status = given('not-covered', facts);
          const { bucket, label } = NOT_COVERED;
          expect(status).toMatchObject({ bucket, label });
          if (state !== 'answered') expect(status).toEqual(NOT_COVERED);
        }
      }
    }
  });

  it('keeps the offer to complain when there is no checked way, and promises no reminder', () => {
    const over = { now: later(15 * DAY), dueAt: REMINDED_AT, remindedAt: REMINDED_AT } as const;
    for (const upstreamState of ['sent', 'acknowledged', 'answered']) {
      for (const reminder of [
        'sent',
        'never_went',
        'not_written',
        'queued',
        'kept_back',
      ] as const) {
        const facts = { ...over, upstreamState, reminder, answer: 'sent' } as const;
        const isReminded = reminder === 'sent';
        const what = isReminded
          ? 'The reminder went more than 14 days ago.'
          : 'No reminder went to this company.';
        expect(given('not-covered', facts)).toEqual({
          ...{ kind: 'mapped', bucket: 'needs_escalation' },
          label: isReminded ? 'No result after the reminder' : 'No result, and no reminder went',
          note: `${what} You can complain to ${REGULATOR}. ${NOT_COVERED.note}`,
        });
      }
    }
    // As before, nobody is named for a place without an office, or before the time is over.
    const sent = { ...over, reminder: 'sent' } as const;
    expect(given('not-covered', { ...sent, regulator: null })).toEqual(NOT_COVERED);
    expect(given('not-covered', { ...sent, now: later(14 * DAY) })).toEqual(NOT_COVERED);
    // What never went, or is a form, is nothing that they did not answer.
    for (const upstreamState of ['draft', 'form']) {
      expect(given('not-covered', { ...sent, upstreamState })).toEqual(NOT_COVERED);
    }
  });

  it('says that no complaint is offered when nobody knows whether the letter went', () => {
    const facts = { ...base, reminder: 'sent', remindedAt: REMINDED_AT } as const;
    const late = { ...facts, now: later(15 * DAY), noLongerHandled: 'not-covered' } as const;
    const counted = { isOnly: true } as const;
    expect(mapStatus({ ...late, counted })).toEqual({
      ...NOT_COVERED,
      note: `Unlisted offers no complaint yet, because nobody knows whether anything went to this company. ${NOT_COVERED.note}`,
    });
    expect(mapStatus({ ...late, counted: { ...counted, isReminder: true } })).toEqual({
      ...NOT_COVERED,
      note: `The first letter and the reminder only count as sent. Unlisted writes no other reminder, but you can still complain by yourself. ${NOT_COVERED.note}`,
    });
  });

  it('says that the company asked for something when no answer went', () => {
    const asked = 'The company asked for something, and';
    const noWay = [
      ['not_sent', `${asked} no answer went from here.`],
      ['set_aside', `${asked} no answer went from here.`],
      ['unknown', `${asked} we cannot tell whether an answer went.`],
      ['queued', `${asked} the answer that is written does not go.`],
    ] as const;
    for (const [answer, says] of noWay) {
      const facts = { upstreamState: 'answered', answer } as const;
      const note = `${says} ${NOT_COVERED.note}`;
      expect(given('not-covered', facts)).toEqual({ ...NOT_COVERED, note });
    }
    expect(given('not-covered', { upstreamState: 'answered', answer: 'sent' })).toEqual(
      NOT_COVERED,
    );
    // Also beside a complaint.
    const late = { upstreamState: 'answered', reminder: 'sent', remindedAt: REMINDED_AT } as const;
    expect(given('not-covered', { ...late, now: later(15 * DAY) })).toMatchObject({
      bucket: 'needs_escalation',
      note: `${asked} no answer went from here. ${COMPLAIN} ${NOT_COVERED.note}`,
    });
  });

  it('says it also of a reply that came when no answer could be written any more', () => {
    // The removal tool notes such a reply, and leaves the request as it was.
    const SAYS = {
      refused: 'The company refused, and no answer went from here.',
      more: `The company asked for something, and no answer went from here.`,
    };
    for (const wants of ['refused', 'more'] as const) {
      for (const upstreamState of ['sent', 'acknowledged']) {
        const facts = { ...base, upstreamState, wants } as const;
        expect(mapStatus({ ...facts, noLongerHandled: 'not-covered' })).toEqual({
          ...NOT_COVERED,
          note: `${SAYS[wants]} ${NOT_COVERED.note}`,
        });
        const off = { ...facts, reminder: 'none', noLongerHandled: 'off-the-list' } as const;
        expect(mapStatus(off)).toMatchObject({
          bucket: 'waiting_on_broker',
          note: `${SAYS[wants]} No reminder will go to this company.`,
        });
        // While there is a way, the removal tool writes an answer.
        expect(mapStatus(facts)).toMatchObject({ note: WAIT });
      }
    }
  });

  it('says it also when somebody here said that they want more, in their name', () => {
    const said = { meaning: 'details', who: 'Anna' } as const;
    const facts = { ...base, upstreamState: 'acknowledged', said, noLongerHandled: 'not-covered' };
    expect(mapStatus({ ...facts, noLongerHandled: 'not-covered' })).toEqual({
      ...NOT_COVERED,
      note: `Anna said: they want an ID or more details. No answer went from here. ${NOT_COVERED.note}`,
    });
    const answered = { ...facts, upstreamState: 'answered', answer: 'sent' } as const;
    expect(mapStatus({ ...answered, noLongerHandled: 'not-covered' })).toEqual(NOT_COVERED);
  });

  it('leaves every result as it is', () => {
    for (const why of ['left-out', 'off-the-list', 'not-covered'] as const) {
      for (const upstreamState of RESULTS) {
        expect(given(why, { upstreamState })).toEqual(given(undefined, { upstreamState }));
      }
      const said = { meaning: 'deleted', who: 'You' } as const;
      const answered = { ...base, upstreamState: 'answered', noLongerHandled: why, said };
      expect(mapStatus(answered)).toMatchObject({ bucket: 'they_say_resolved' });
    }
  });

  it('shows what somebody said also while an answer waits that does not go', () => {
    const facts = { ...base, upstreamState: 'answered', answer: 'queued' } as const;
    const said = { meaning: 'nothing', who: 'You' } as const;
    expect(mapStatus({ ...facts, said, noLongerHandled: 'not-covered' })).toMatchObject({
      bucket: 'they_say_resolved',
    });
  });

  it('never says by itself that something was deleted', () => {
    for (const { label, note } of [LEFT_OUT, OFF_THE_LIST, NOT_COVERED]) {
      expect(`${label} ${note}`).not.toMatch(/delet/i);
    }
  });
});
