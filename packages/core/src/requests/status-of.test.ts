import { describe, expect, it } from 'vitest';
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
