import { describe, expect, it } from 'vitest';
import { NOTHING_KEPT_BACK, type KeptBack } from './kept-back.js';
import type { RequestSummary } from './request.js';
import { statusOf, type StatusContext } from './status-of.js';
import { ref } from './test-support.js';

const DAY = 86_400_000;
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
