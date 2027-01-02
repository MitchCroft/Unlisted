import { describe, expect, it } from 'vitest';
import { NOTHING_KEPT_BACK, type KeptBack } from './kept-back.js';
import type { CountedRequest } from './counted-as-sent.js';
import type { RequestSummary } from './request.js';
import { asReplyId } from '../replies/reply.js';
import { statusOf, type StatusContext } from './status-of.js';
import { ref } from './test-support.js';

const DAY = 86_400_000;
const LEFT_OUT = { reason: 'left-out', since: undefined } as const;
const REMINDED_AT = new Date('2026-12-01T09:30:00Z');

const reminded: RequestSummary = {
  ref: ref('alpha'),
  brokerKey: 'alpha',
  brokerName: 'Alpha Synthetic',
  ownPhoneCompany: false,
  state: 'sent',
  via: 'email',
  law: 'australia',
  sentAt: new Date('2026-11-01T09:30:00Z'),
  dueAt: new Date('2026-12-01T09:30:00Z'),
  reminderAfterDays: 30,
  answer: 'not_sent',
  reminder: 'sent',
  remindedAt: REMINDED_AT,
  sendRefused: false,
  byHandOnly: false,
};
const context = (more: Partial<StatusContext> = {}): StatusContext => ({
  now: REMINDED_AT,
  regulatorOf: (law) => (law === 'australia' ? 'the Example Commissioner' : null),
  autopilotSendsIt: false,
  keptBack: NOTHING_KEPT_BACK,
  isOwner: true,
  counted: new Map(),
  ...more,
});

describe('[read-model] the status of a stored request', () => {
  it('changes when enough time has passed, although nothing was read or stored', () => {
    const after = (days: number) =>
      statusOf(reminded, context({ now: new Date(REMINDED_AT.getTime() + days * DAY + 1) }));
    expect(after(13)).toMatchObject({ bucket: 'waiting_on_broker' });
    expect(after(14)).toMatchObject({
      bucket: 'needs_escalation',
      note: expect.stringContaining('the Example Commissioner') as string,
    });
  });

  it('names the regulator of the law that the request cites, and none without one', () => {
    const later = context({ now: new Date(REMINDED_AT.getTime() + 20 * DAY) });
    expect(statusOf({ ...reminded, law: 'other' }, later)).toMatchObject({
      bucket: 'waiting_on_broker',
    });
    const { law: _, ...withoutLaw } = reminded;
    expect(statusOf(withoutLaw, later)).toMatchObject({ bucket: 'waiting_on_broker' });
  });

  it('takes the rest from the request', () => {
    const { remindedAt: _, ...base } = reminded;
    const waiting = { ...base, reminder: 'not_written' } as const;
    expect(statusOf(waiting, context())).toEqual({
      kind: 'mapped',
      bucket: 'waiting_on_broker',
      label: 'Sent and waiting',
      note: 'We wait 30 days before a reminder.',
    });
    expect(statusOf({ ...waiting, via: 'form' }, context())).toMatchObject({
      label: 'Form submitted and waiting',
    });
    expect(statusOf({ ...waiting, answer: 'queued', state: 'answered' }, context())).toMatchObject({
      label: 'Answer drafted',
    });
    expect(
      statusOf({ ...waiting, state: 'suppressed', ownPhoneCompany: true }, context()),
    ).toMatchObject({ label: 'They say you are opted out' });
    expect(statusOf({ ...waiting, state: 'later' }, context())).toEqual({
      kind: 'unmapped',
      upstreamState: 'later',
    });
  });

  it('says who sends a reminder: autopilot, the person after a look, or the person by hand', () => {
    const { remindedAt: _, ...base } = reminded;
    const written = { ...base, reminder: 'queued' } as const;
    expect(statusOf(written, context())).toMatchObject({ bucket: 'needs_you' });
    expect(statusOf(written, context({ autopilotSendsIt: true }))).toMatchObject({
      bucket: 'waiting_on_broker',
    });
    expect(
      statusOf({ ...written, byHandOnly: true }, context({ autopilotSendsIt: true })),
    ).toMatchObject({ bucket: 'needs_you' });
  });
});

describe('[status-mapping] the status of a request whose reminder the app keeps back', () => {
  const { remindedAt: _, ...base } = reminded;
  const written: RequestSummary = { ...base, reminder: 'queued' };
  const leftOut: KeptBack = {
    requests: new Map([[base.ref, { reason: 'left-out', since: REMINDED_AT }]]),
    damaged: [],
  };
  const shown = (request: RequestSummary, more: Partial<StatusContext> = {}) =>
    statusOf(request, context({ keptBack: leftOut, ...more }));
  const NOTE = 'You set the reminder aside. None goes to this company until you undo that.';

  it('is the same whether upstream has written it again or not', () => {
    for (const reminder of ['queued', 'not_written'] as const) {
      for (const byHandOnly of [true, false]) {
        const request = { ...written, reminder, byHandOnly };
        expect(shown(request)).toEqual({
          kind: 'mapped',
          bucket: 'waiting_on_broker',
          label: 'Sent and waiting',
          note: NOTE,
        });
      }
    }
    const late = new Date(REMINDED_AT.getTime() + 14 * DAY + 1);
    expect(shown(written, { now: late })).toMatchObject({
      bucket: 'needs_escalation',
      label: 'No result, and no reminder went',
      note: 'No reminder went to this company. You can complain to the Example Commissioner.',
    });
  });

  it('names the regulator still when that is undone, until a reminder went', () => {
    const late = new Date(REMINDED_AT.getTime() + 14 * DAY + 1);
    const undone = (reminder: RequestSummary['reminder']) =>
      shown({ ...written, reminder }, { now: late, keptBack: NOTHING_KEPT_BACK });
    const named = expect.stringContaining(
      'You can complain to the Example Commissioner.',
    ) as string;
    expect(undone('not_written')).toMatchObject({ bucket: 'needs_escalation', note: named });
    expect(undone('queued')).toMatchObject({ bucket: 'needs_you', note: named });
  });

  it('tells others than the owner that only the owner can undo it', () => {
    expect(shown(written, { isOwner: false })).toMatchObject({
      note: 'The reminder was set aside. Only the owner of these requests can undo that.',
    });
  });

  it('is as before for every other request, and where the reminder went or none comes', () => {
    const other = { ...written, ref: ref('bravo') };
    expect(shown(other)).toEqual(statusOf(other, context()));
    for (const reminder of ['sent', 'never_went', 'none', 'no_further', 'unknown'] as const) {
      const request = { ...reminded, reminder };
      expect(shown(request)).toEqual(statusOf(request, context()));
    }
  });

  it('says that nobody can tell, for each request, when what is stored is damaged', () => {
    const keptBack: KeptBack = { ...leftOut, damaged: ['reminder_kept_back.request_ref'] };
    expect(shown({ ...written, ref: ref('bravo') }, { keptBack })).toMatchObject({
      bucket: 'waiting_on_broker',
      note: expect.stringMatching(/^We cannot tell any more whether you set/) as string,
    });
    expect(shown(written, { keptBack })).toMatchObject({ note: NOTE });
  });

  it('still says who sends the answer or the first letter', () => {
    const byHand = { ...written, byHandOnly: true };
    expect(shown({ ...byHand, state: 'answered', answer: 'queued' })).toMatchObject({
      label: 'Answer drafted',
      note: expect.stringContaining('send it yourself') as string,
    });
    expect(shown({ ...byHand, state: 'refused' })).toEqual({
      kind: 'mapped',
      bucket: 'needs_escalation',
      label: 'Refused twice',
    });
  });
});

describe('[review-approve] the status of a request whose letter only counts as sent', () => {
  const { remindedAt: _, ...base } = reminded;
  const waiting: RequestSummary = { ...base, reminder: 'not_written' };
  const counts = (more: CountedRequest, days = 0) =>
    context({
      now: new Date(REMINDED_AT.getTime() + days * DAY + 1),
      counted: new Map([[waiting.ref, more]]),
    });
  const ONLY = { isFirst: true, isOnly: true } as const;
  const WHY =
    'Unlisted offers no complaint yet, because nobody knows whether anything went to this company.';

  it('does not say that it was sent, and keeps the time limit and the reminder', () => {
    const before = context({ now: new Date('2026-11-10T09:30:00Z') });
    const about = { ...counts(ONLY), now: before.now };
    expect(statusOf(waiting, about)).toEqual({
      ...statusOf(waiting, before),
      label: 'Counted as sent, and waiting',
    });
    expect(statusOf({ ...waiting, reminder: 'queued' }, about)).toEqual(
      statusOf({ ...waiting, reminder: 'queued' }, before),
    );
  });

  it('names no regulator without a reminder that went for certain, and says why', () => {
    const notes = {
      not_written: `The time before a reminder is over. A reminder is written the next time Unlisted looks for what is due. ${WHY}`,
      queued: `A reminder is written and waits to be sent. You have to approve it first. ${WHY}`,
    } as const;
    for (const reminder of ['not_written', 'queued'] as const) {
      expect(statusOf({ ...waiting, reminder }, counts(ONLY, 15))).toMatchObject({
        bucket: reminder === 'queued' ? 'needs_you' : 'waiting_on_broker',
        note: notes[reminder],
      });
    }
    const keptBack = { requests: new Map([[waiting.ref, LEFT_OUT]]), damaged: [] };
    expect(statusOf(waiting, { ...counts(ONLY, 15), keptBack })).toMatchObject({
      bucket: 'waiting_on_broker',
      note: `You set the reminder aside. None goes to this company until you undo that. ${WHY}`,
    });
  });

  it('names none either when the reminder only counts as sent as well', () => {
    const both = { ...ONLY, isReminder: true } as const;
    const says =
      'The first letter and the reminder only count as sent. Unlisted writes no other reminder';
    expect(statusOf(reminded, counts(both, 13))).toMatchObject({ note: `${says}.` });
    expect(statusOf(reminded, counts(both, 15))).toEqual({
      kind: 'mapped',
      bucket: 'waiting_on_broker',
      label: 'Counted as sent, and waiting',
      note: `${says}, but you can still complain by yourself.`,
    });
    // There is nobody to complain to.
    const { law: _law, ...nowhere } = reminded;
    expect(statusOf(nowhere, counts(both, 15))).toMatchObject({
      note: `${says}. We have no regulator to name for this place.`,
    });
  });

  it('says of an answer that only counts as sent that it does', () => {
    const answered = { ...waiting, state: 'answered', answer: 'sent' } as const;
    const early = { now: new Date('2026-11-10T09:30:00Z') };
    const before = statusOf(answered, context(early));
    expect(before).toMatchObject({ label: 'Answer sent and waiting' });
    expect(statusOf(answered, { ...counts({ isAnswer: true }), ...early })).toEqual({
      ...before,
      label: 'Answer counted as sent, and waiting',
    });
    expect(statusOf(answered, { ...counts({ isFirst: true }), ...early })).toEqual(before);
  });

  it('gives no reason where no complaint would be offered in any case', () => {
    const { law: _law, ...nowhere } = waiting;
    const status = statusOf(nowhere, counts(ONLY, 15));
    expect(status).toMatchObject({ bucket: 'waiting_on_broker' });
    expect(status).not.toMatchObject({ note: expect.stringContaining(WHY) as string });
  });

  it('names the regulator again once a reminder went for certain', () => {
    expect(statusOf(reminded, counts({ isFirst: true }, 15))).toEqual(
      statusOf(reminded, context({ now: counts({}, 15).now })),
    );
  });

  it('never says of a reminder that only counts as sent that it went', () => {
    const only = { isReminder: true } as const;
    expect(statusOf(reminded, counts(only, 15))).toEqual({
      kind: 'mapped',
      bucket: 'needs_escalation',
      label: 'No result so far',
      note: 'The reminder counts as sent, and nobody knows whether it went. That was more than 14 days ago. You can complain to the Example Commissioner.',
    });
    const early = statusOf(reminded, counts(only, 3));
    expect(early).toMatchObject({ label: 'Sent and waiting' });
    expect(early).not.toMatchObject({ note: expect.stringContaining('has gone') as string });
  });
});

describe('[status-mapping] the status of a request that the removal tool does nothing more for', () => {
  const form: RequestSummary = { ...reminded, state: 'form', via: 'form', reminder: 'none' };

  it('follows what the record says, and what the removal tool was asked', () => {
    expect(statusOf(form, context())).toMatchObject({ label: 'Form needed' });
    expect(statusOf({ ...form, noLongerHandled: 'left-out' }, context())).toMatchObject({
      label: 'Left out',
    });
    expect(statusOf({ ...reminded, notCovered: true }, context())).toMatchObject({
      label: 'No checked way to reach them',
    });
  });

  it('says what the last reply wanted, when no answer to it could be written', () => {
    const last = { id: asReplyId('reply-1'), isClear: true, wants: 'more' } as const;
    const keptBack = { ...NOTHING_KEPT_BACK, answers: new Map([[reminded.ref, last]]) };
    const gone = { ...reminded, answer: 'not_sent', notCovered: true } as const;
    expect(statusOf(gone, { ...context(), keptBack })).toMatchObject({
      note: expect.stringContaining('The company asked for something, and no answer') as string,
    });
  });

  it('is that there is no checked way when both are so, because then nothing goes at all', () => {
    const both = { noLongerHandled: 'left-out', notCovered: true } as const;
    const queued = { ...reminded, state: 'answered', answer: 'queued', ...both } as const;
    expect(statusOf(queued, context())).toMatchObject({ label: 'No checked way to reach them' });
  });
});
