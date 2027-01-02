import type { UpstreamRequest } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { parseUpstreamRecord } from './record.js';

type Json = Record<string, unknown>;

const PROFILE = {
  ...{ name: 'Zoë Example', email: 'zoe@example.org', email2: 'z@example.net', place: 'australia' },
  ...{ city: 'Perth', region: '', country: 'Australia' },
};
const ALL = ['name', 'addresses', 'where', 'place'];

/** A made-up record with one request, as it is read. */
function read({
  profile = PROFILE,
  request = {},
  broker = {},
  mail = [],
  key = 'alpha',
}: {
  readonly profile?: unknown;
  readonly request?: Json;
  readonly broker?: Json;
  readonly mail?: readonly Json[];
  readonly key?: string;
}): UpstreamRequest {
  const text = JSON.stringify({
    profile,
    brokers: { [key]: { name: 'Alpha', email: 'privacy@alpha.example.org', ...broker } },
    requests: {
      'req-1': {
        ...{ ref: 'req-1', broker: key, state: 'sent', sent_at: 1_764_580_000, law: 'australia' },
        ...{ subject: 'Subject', body: 'Letter', log: [], ...request },
      },
    },
    mail: mail.map((each) => ({ ref: 'req-1', subject: 'Re', body: 'Text', ...each })),
  });
  const [found] = parseUpstreamRecord(text).requests;
  if (found === undefined) throw new Error('No request');
  return found;
}
const hasOf = (input: Parameters<typeof read>[0]) =>
  read(input).details?.texts.map(({ what, followUp, has, isCertain }) => [
    followUp ?? what,
    has,
    ...(isCertain === undefined ? [] : [isCertain]),
  ]);

describe('[review-approve] with which details the texts of a request are written', () => {
  it('follows from what kind each of them is', () => {
    const labels = ['answer-wants_id', 'answer-partial', 'reminder', 'final-notice'];
    expect(hasOf({ mail: labels.map((label) => ({ label })) })).toEqual([
      ['letter', ALL],
      ['answer-wants_id', ['name']],
      ['answer-partial', ['name', 'addresses']],
      ['reminder', ['name']],
      ['final-notice', ['name', 'law']],
    ]);
  });

  it('is known of the letter and of the text for the form, when the company asked for its form', () => {
    const request = { state: 'form', via: 'form', body: 'Form', email_body: 'Letter' };
    const details = read({ request }).details;
    expect(details?.texts).toEqual([
      { what: 'letter', text: read({}).details?.texts[0]?.text, has: ALL },
      { what: 'form', text: expect.any(String) as string, has: ['name'] },
    ]);
    expect(details?.texts[0]?.text).not.toBe(details?.texts[1]?.text);
  });

  it('is nothing of a text for a form that names nobody', () => {
    const form = { state: 'form', via: 'form', body: 'Form' };
    const body =
      'Please remove my own matching record and stop sharing it. Reference req-1. Zoë Example';
    expect(hasOf({ request: { ...form, body } })).toEqual([['form', []]]);
    expect(hasOf({ request: form, key: 'more-serasa' })).toEqual([['form', []]]);
  });

  it.each([
    ['a follow-up of a kind that this version does not know', { mail: [{ label: 'new' }] }, 'new'],
    [
      'a company with texts of its own',
      { mail: [{ label: 'reminder' }], broker: { regional: true } },
      'reminder',
    ],
    [
      'a request with texts of its own',
      { mail: [{ label: 'reminder' }], request: { regional_place: 'hong_kong' } },
      'reminder',
    ],
  ] as const)('cannot be told of %s', (_what, input, name) => {
    expect(hasOf(input)?.at(-1)).toEqual([name, ALL, false]);
  });

  it('is another one exactly when that detail is another one', () => {
    const { details } = read({});
    const changed = (profile: Json, request: Json = {}) =>
      Object.entries(read({ profile: { ...PROFILE, ...profile }, request }).details?.now ?? {})
        .filter(([part, print]) => details?.now[part as 'name'] !== print)
        .map(([part]) => part);
    expect(changed({})).toEqual([]);
    expect(changed({ name: 'Zoë Newname' })).toEqual(['name']);
    expect(changed({ email: 'new@example.org' })).toEqual(['addresses']);
    expect(changed({ email2: '' })).toEqual(['addresses']);
    expect(changed({ reply_only: true })).toEqual(['addresses']);
    expect(changed({ city: 'Hobart' })).toEqual(['where']);
    expect(changed({ place: 'new_zealand' })).toEqual(['place', 'letter']);
    expect(changed({}, { law: 'nz_privacy' })).toEqual(['law']);
    // Upstream leaves it out or saves nothing in it.
    expect(changed({ region: undefined })).toEqual([]);
  });

  it('says for another place whether the first letter is the same there', () => {
    const at = (place: string) => read({ profile: { ...PROFILE, place } }).details?.now;
    expect(at('sweden')?.place).not.toBe(at('eu')?.place);
    expect(at('sweden')?.letter).toBe(at('eu')?.letter);
    expect(at('spain')?.letter).not.toBe(at('eu')?.letter);
    // In Paraguay it says something else from a day on, and in Hong Kong it is none of the ordinary ones.
    for (const place of ['paraguay', 'hong_kong', 'atlantis']) {
      expect(at(place)).not.toHaveProperty('letter');
    }
  });

  it('is the name for a reminder on the page with the forms, also where the text for a form has none', () => {
    const body = 'To the privacy contact at Serasa,\n\nI sent you a privacy request on 2026-11-01';
    const request = { state: 'form', via: 'form', body };
    expect(hasOf({ request, key: 'more-serasa' })).toEqual([['form', ['name']]]);
  });

  it('repeats none of them, and nothing of a text', () => {
    const { details } = read({ mail: [{ label: 'reminder' }] });
    expect(JSON.stringify(details)).not.toMatch(/Zoë|example|Perth|Australia|Letter|Text/);
  });

  it('is left out when there are no details', () => {
    expect(read({ profile: null })).not.toHaveProperty('details');
  });
});

describe('[review-approve] the subject of a first letter, which each follow-up continues', () => {
  const LAW = 'Privacy Act 1988 direct marketing opt-out and destruction request';
  const subjectOf = (subject: unknown, request: Json = {}) =>
    read({ request: { subject, ...request } }).details?.subject;

  it('has the name where the removal tool puts it behind the law', () => {
    expect(subjectOf(`${LAW} from Zoë Example [req-1]`)).toEqual({
      text: expect.any(String) as string,
      has: ['name'],
    });
    // It may be an earlier name. Nobody looks for one.
    expect(subjectOf(`${LAW} from Somebody Else [req-1]`)?.has).toEqual(['name']);
    const form = { via: 'form', body: 'Form', email_body: 'Letter' };
    expect(subjectOf(`${LAW} from Zoë Example [req-1]`, form)?.has).toEqual(['name']);
  });

  it.each([
    ['of a form', `${LAW} [req-1]`],
    ['that the company asks for', 'Remove Zoë Example from your lists [req-1]'],
    ['of a German letter', 'Antrag auf Löschung (Art. 17 DSGVO): [req-1]'],
    ['of another request', `${LAW} from Zoë Example [req-2]`],
  ])('has none that is known in one %s', (_what, subject) => {
    expect(subjectOf(subject)?.has).toEqual([]);
  });

  it('is named by a follow-up only if that one has exactly this subject', () => {
    const subject = `${LAW} from Zoë Example [req-1]`;
    const mail = [
      { label: 'reminder', subject: `Re: ${subject}` },
      { label: 'answer-refused', subject: `Re: ${subject} ` },
    ];
    const { details } = read({ request: { subject }, mail });
    expect(details?.texts.map(({ continues }) => continues)).toEqual([
      undefined,
      details?.subject?.text,
      undefined,
    ]);
    expect(JSON.stringify(details)).not.toMatch(/Zoë|Privacy/);
  });

  it('is left out when there is none', () => {
    expect(read({ request: { subject: 5 } }).details).not.toHaveProperty('subject');
  });
});

describe('[review-approve] the newest follow-up that was set aside', () => {
  const day = '2026-12-04  ';
  it.each([
    ['Answer wants id set aside, not sent.', 'answer'],
    ['Reminder set aside, not sent.', 'reminder'],
    ['Final notice set aside, not sent.', 'final-notice'],
  ])('is known by its line: %s', (line, what) => {
    const log = [`${day}Reminder set aside, not sent.`, `${day}${line}`, `${day}Reply: received.`];
    expect(read({ request: { log } }).setAside).toEqual({ line: 1, what });
  });

  it('is none when there is no such line', () => {
    expect(read({ request: { log: [`${day}Answer wants id sent.`] } })).not.toHaveProperty(
      'setAside',
    );
  });
});
