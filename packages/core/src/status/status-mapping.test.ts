import { describe, expect, it } from 'vitest';
import { mapStatus, type StatusInput } from './status-mapping.js';

const REGULATOR = 'the Example Privacy Commissioner';
const base: StatusInput = {
  upstreamState: 'sent',
  hasFormSheet: false,
  ownPhoneCompany: false,
  answer: 'not_sent',
  reminder: 'not_written',
  reminderAfterDays: 30,
  regulator: REGULATOR,
};
const WAIT = 'We wait 30 days before a reminder.';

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
    ['bounced', false, 'closed', 'Their email address does not work'],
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
      'The broker asked for something, and no answer went from here.',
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

  it('reports a state it does not know as unmapped', () => {
    expect(mapStatus({ ...base, upstreamState: 'something_new' })).toEqual({
      kind: 'unmapped',
      upstreamState: 'something_new',
    });
  });
});

describe('[honest-wording] mapStatus', () => {
  const note = (input: Partial<StatusInput>): string | undefined => {
    const status = mapStatus({ ...base, ...input });
    return status.kind === 'mapped' ? status.note : undefined;
  };

  it.each([30, 45, 52])('says how long we wait before a reminder: %i days', (reminderAfterDays) => {
    expect(note({ reminderAfterDays })).toBe(
      `We wait ${String(reminderAfterDays)} days before a reminder.`,
    );
  });

  it('does not say that a reminder has gone while it waits to be sent', () => {
    expect(note({ reminder: 'queued' })).toBe('A reminder is written and waits to be sent.');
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
    expect(note({ reminder: 'none' })).toBe('No reminder will go to this broker.');
  });

  const everything = [
    ...['draft', 'form', 'sent', 'acknowledged', 'answered', 'done', 'no_record', 'refused'],
    ...['bounced', 'suppressed', 'form_blocked', 'form_followup', 'id_wall'],
  ].flatMap((upstreamState) =>
    [true, false].flatMap((hasFormSheet) =>
      [true, false].flatMap((ownPhoneCompany) =>
        (['queued', 'sent', 'set_aside', 'not_sent'] as const).flatMap((answer) =>
          (['not_written', 'queued', 'sent', 'none'] as const).flatMap((reminder) =>
            [REGULATOR, null].map((regulator): StatusInput => ({
              ...{ upstreamState, hasFormSheet, ownPhoneCompany },
              ...{ answer, reminder, regulator, reminderAfterDays: 30 },
            })),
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

  it('never says that a broker holds nothing, only that they say so', () => {
    const claims = shown.filter(({ text }) => /hold nothing/i.test(text));
    expect(claims).not.toEqual([]);
    for (const { text } of claims) expect(text).toMatch(/^They say /);
  });

  it('never calls a form "emailed"', () => {
    for (const { input, text } of shown.filter(({ input }) => input.hasFormSheet)) {
      expect(text).not.toMatch(/e-?mailed/i);
      // A bounce is about the broker's address, so only its label may speak of email at all.
      if (input.upstreamState !== 'bounced') expect(text).not.toMatch(/e-?mail/i);
    }
  });

  it('never calls the waiting time a legal deadline, and never promises a second reminder', () => {
    for (const { input, text } of shown) {
      expect(text).not.toMatch(/legal|deadline|\blaw\b|second|another|next reminder/i);
      if (input.reminder !== 'not_written') expect(text).not.toContain('before a reminder');
    }
  });
});
