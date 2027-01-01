import { describe, expect, it } from 'vitest';
import { viewState } from './parse-state.js';
import { perhapsNotSent, sentLetter } from './sent-letter.js';
import type { RequestView } from './state-view.js';

type Request = Readonly<Record<string, unknown>>;

/** The lines that upstream logs, without their date. */
const SENT = 'Sent. They have until 2027-01-28.';
const FORM_WENT = 'Form submitted. They have until 2027-01-28.';
const USE_FORM = 'Reply: use_form.';
const MOVED = 'Reply: moved.';

function viewOf(log: readonly string[], request: Request): RequestView {
  const { requests } = viewState({
    requests: {
      'req-1': {
        broker: 'alpha',
        state: 'sent',
        sent_at: 1_798_506_841,
        subject: 'Subject',
        body: 'Dear Alpha,\n\nPlease delete',
        log: log.map((line) => `2026-12-29  ${line}`),
        ...request,
      },
    },
  });
  const [found] = requests;
  if (found === undefined) throw new Error('Expected a request');
  return found;
}
const read = (log: readonly string[], request: Request): unknown =>
  sentLetter(viewOf(log, request));

const FORM = { via: 'form', body: 'Text for the form' };
const LETTER = { subject: 'Subject', text: 'Dear Alpha,\n\nPlease delete' };
const KEPT = { email_body: 'The earlier letter' };

describe('[state-contract] whether what the record has is the letter that went', () => {
  it.each<readonly [string, readonly string[], Request]>([
    ['it went', ['Letter written.', SENT], {}],
    ['they answered', ['Letter written.', SENT, 'Reply: received.', 'Their reference: 7.'], {}],
    ['a follow-up went', [SENT, 'Reply: wants_id.', 'Answer wants id sent.'], {}],
    ['a problem with their link was answered', [SENT, 'Answer form broken sent.'], {}],
    ['it goes again to another address', [SENT, MOVED], { state: 'draft' }],
    ['it went again', [SENT, MOVED, SENT], {}],
    ['a reply came while it waited to go again', [SENT, MOVED, SENT, 'Reply: received.'], {}],
    ['the list has another address', [SENT, 'The list now gives a@example.org for requests.'], {}],
    ['it bounced, and they have no form', [SENT, 'Reply: bounced.'], { state: 'bounced' }],
    ['it took the place of a form that never went', ['Form sheet written.', SENT], {}],
    [
      'upstream put it back after a problem with the form',
      [SENT, USE_FORM, 'Form or verification link broken.', 'Answer form broken sent.'],
      { state: 'answered' },
    ],
    ['a new letter went after the form', [SENT, USE_FORM, FORM_WENT, MOVED, SENT], {}],
  ])('gives the letter when %s', (_when, log, request) => {
    expect(read(log, request)).toEqual(LETTER);
  });

  it.each<readonly [string, readonly string[], Request, unknown]>([
    [
      'they asked for their form',
      [SENT, USE_FORM],
      FORM,
      { subject: 'Subject', text: 'The earlier letter' },
    ],
    [
      'they asked for it twice',
      [SENT, USE_FORM, USE_FORM],
      FORM,
      { subject: 'Subject', text: 'The earlier letter' },
    ],
    // The subject is that of the new letter by then.
    ['a new letter waits', [SENT, USE_FORM, MOVED], {}, { text: 'The earlier letter' }],
    [
      'the new letter bounced',
      [SENT, USE_FORM, MOVED, 'Bounced: a@example.org does not exist.'],
      FORM,
      { text: 'The earlier letter' },
    ],
  ])('gives the one that upstream kept when %s', (_when, log, request, letter) => {
    expect(read(log, { ...request, ...KEPT })).toEqual(letter);
  });

  it.each<readonly [string, readonly string[], Request]>([
    ['the form went after the letter', [SENT, USE_FORM, FORM_WENT], FORM],
    ['a form waits after a bounce', [SENT, 'Reply: bounced.'], FORM],
    [
      'the mail server knew no such address',
      [SENT, 'Bounced: a@example.org does not exist.'],
      FORM,
    ],
    ['a reminder waits as a form', [SENT, 'Reminder placed on your forms page.'], FORM],
    [
      'the list now has only a form',
      [SENT, MOVED, 'The list now gives only their form: written as a form sheet.'],
      FORM,
    ],
    ['a new letter waits after the form went', [SENT, USE_FORM, FORM_WENT, MOVED], {}],
    ['a new letter waits after a bounce', [SENT, 'Reply: bounced.', MOVED], {}],
    [
      'a new letter waits after the mail server knew no such address',
      [SENT, 'Bounced: a@example.org does not exist.', MOVED],
      {},
    ],
    [
      'a new letter waits after a reminder by form',
      [SENT, 'Reminder placed on your forms page.', MOVED],
      {},
    ],
    [
      'a new letter waits after the list had only a form',
      [SENT, MOVED, 'The list now gives only their form: written as a form sheet.', MOVED],
      {},
    ],
    [
      'a mail went, and upstream has only a form in its history',
      ['Letter written.', 'Bounced: a@example.org does not exist.', FORM_WENT],
      { ...FORM, sent_ids: ['<1@example.org>'] },
    ],
    [
      'a reply was all that made upstream count the new letter as sent',
      [SENT, USE_FORM, FORM_WENT, MOVED, SENT, 'Reply: received.'],
      {},
    ],
    [
      'the same, and it is a form again',
      [SENT, USE_FORM, FORM_WENT, MOVED, SENT, USE_FORM],
      { ...FORM, ...KEPT },
    ],
    [
      'an older version kept no copy, and put back the text for the form',
      [SENT, USE_FORM, 'Answer form broken sent.'],
      { body: 'Text for the form' },
    ],
    [
      'the same, and they asked for the form again',
      [SENT, USE_FORM, 'Answer form broken sent.', USE_FORM],
      { ...FORM, email_body: 'Text for the form' },
    ],
    [
      'the text for the form was put back after a bounce',
      [SENT, 'Reply: bounced.', 'Answer form details sent.'],
      {},
    ],
    ['the history is missing', [], {}],
    ['the history does not say so', ['Letter written.'], {}],
    ['the history is not text', [], { log: [7] }],
    ['the text is missing', [SENT], { body: undefined }],
    ['the text is not text', [SENT], { body: 7 }],
    ['the way it went is odd', [SENT], { via: 'post' }],
    ['a new letter waits after only a form went', [FORM_WENT, MOVED, SENT, 'Reply: received.'], {}],
  ])('is unknown when %s', (_when, log, request) => {
    expect(read(log, request)).toBe('unknown');
  });

  it.each<readonly [string, readonly string[], Request]>([
    ['nothing went', ['Letter written.'], { state: 'draft', sent_at: 0 }],
    ['a form waits', ['Form sheet written.'], { ...FORM, state: 'form', sent_at: 0 }],
    ['only a form went', ['Form sheet written.', FORM_WENT, 'Reply: received.'], FORM],
    [
      'the letter bounced and the form went',
      ['Letter written.', 'Bounced: a@example.org does not exist.', FORM_WENT],
      FORM,
    ],
    ['a first letter waits after only a form went', [FORM_WENT, MOVED], { state: 'draft' }],
  ])('is left out when %s', (_when, log, request) => {
    expect(read(log, request)).toBeUndefined();
  });

  it('gives no subject when the record has none', () => {
    expect(read([SENT], { subject: undefined })).toEqual({ text: LETTER.text });
  });
});

describe('[state-contract] [sent-log] a line that says that a letter went which may have gone nowhere', () => {
  const RECEIVED = 'Reply: received.';
  const TO = 'privacy@new.example.org';
  const DAY = '2026-12-29';

  it.each<readonly [string, readonly string[], Request, number]>([
    ['a letter had gone', [SENT, MOVED, SENT, RECEIVED], {}, 2],
    ['only a form had gone', [FORM_WENT, MOVED, SENT, RECEIVED], {}, 2],
    ['it happened twice', [SENT, MOVED, SENT, MOVED, SENT, RECEIVED], {}, 4],
    ['more came after it', [SENT, MOVED, SENT, RECEIVED, 'Reply: refused.'], {}, 2],
  ])('is that line, with the letter, when %s', (_when, log, request, line) => {
    expect(perhapsNotSent(viewOf(log, request), TO)).toEqual({
      ...{ line, day: DAY, letter: { to: TO, ...LETTER } },
    });
  });

  it.each<readonly [string, readonly string[]]>([
    ['nothing had gone before', ['Letter written.', SENT, RECEIVED]],
    [
      'something else happened between the two',
      [SENT, MOVED, SENT, 'They are on the list.', RECEIVED],
    ],
    ['nobody has answered since', [SENT, MOVED, SENT]],
    ['a reminder went, and not the letter', [SENT, 'Reminder sent.', RECEIVED]],
    ['it was the form', [SENT, USE_FORM, FORM_WENT, RECEIVED]],
  ])('is none when %s', (_when, log) => {
    expect(perhapsNotSent(viewOf(log, {}), TO)).toBeUndefined();
  });

  it('has the letter from where upstream keeps it, and none that is not whole', () => {
    const log = [SENT, MOVED, SENT, USE_FORM];
    expect(perhapsNotSent(viewOf(log, { ...FORM, ...KEPT }), TO)?.letter?.text).toBe(
      'The earlier letter',
    );
    const whole = { line: 2, day: DAY };
    expect(perhapsNotSent(viewOf(log, FORM), TO)).toEqual(whole);
    expect(perhapsNotSent(viewOf(log, { subject: undefined }), TO)).toEqual(whole);
    expect(perhapsNotSent(viewOf(log, {}), undefined)).toEqual(whole);
  });
});
