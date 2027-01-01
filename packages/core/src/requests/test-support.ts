import { asRequestRef, type RequestRef } from '../ids.js';
import type {
  UpstreamRecord,
  UpstreamRequest,
  WaitingLetter,
  WentLine,
} from '../ports/upstream.js';

/** Helpers for the tests of the read model. All data is synthetic. */

export const ref = (name: string): RequestRef => asRequestRef(`req-${name}`);

export const SENT_AT = new Date('2026-12-01T09:30:00Z');

/** A request whose letter has gone. */
export const sent = (name: string, more: Partial<UpstreamRequest> = {}): UpstreamRequest => ({
  ref: ref(name),
  brokerKey: `broker-${name}`,
  brokerName: `Broker ${name}`,
  ownPhoneCompany: false,
  state: 'sent',
  via: 'email',
  law: 'australia',
  sentAt: SENT_AT,
  dueAt: new Date('2026-12-31T09:30:00Z'),
  reminderAfterDays: 30,
  answer: 'not_sent',
  reminder: 'not_written',
  sentLetter: { subject: `Privacy request ${name}`, text: `Dear ${name}, delete my data.` },
  log: ['2026-12-01 written', '2026-12-01 sent'],
  wentLines: [{ line: 1, what: 'first-letter' }],
  letterIds: [`<1.${name}@example.org>`],
  sendRefused: false,
  ...more,
});

/** The request after more of its letters went: by mail, or `byHand`. */
export function went(
  request: UpstreamRequest,
  what: WentLine['what'],
  { byHand = false, ...more }: Partial<UpstreamRequest> & { readonly byHand?: boolean } = {},
): UpstreamRequest {
  const { log, wentLines = [], letterIds = [], ref: its } = request;
  return {
    ...request,
    log: [...log, `2026-12-02 ${what} sent`],
    wentLines: [...wentLines, { line: log.length, what }],
    letterIds: byHand
      ? letterIds
      : [...letterIds, `<${String(letterIds.length + 1)}.${its}@example.org>`],
    ...more,
  };
}

/** The request after replies of these kinds were read. */
export const replied = (
  request: UpstreamRequest,
  kinds: readonly string[],
  more: Partial<UpstreamRequest> = {},
): UpstreamRequest => ({
  ...request,
  log: [...request.log, ...kinds.map((kind) => `2026-12-04  Reply: ${kind}.`)],
  replyLines: [
    ...(request.replyLines ?? []),
    ...kinds.map((kind, index) => ({ line: request.log.length + index, kind })),
  ],
  ...more,
});

/** A request whose letter waits. */
export const draft = (name: string, more: Partial<UpstreamRequest> = {}): UpstreamRequest => ({
  ref: ref(name),
  brokerKey: `broker-${name}`,
  brokerName: `Broker ${name}`,
  ownPhoneCompany: false,
  state: 'draft',
  via: 'email',
  law: 'australia',
  answer: 'not_sent',
  reminder: 'none',
  log: ['2026-12-01 written'],
  sendRefused: false,
  ...more,
});

export const waits = (name: string, more: Partial<WaitingLetter> = {}): WaitingLetter => ({
  ref: ref(name),
  kind: 'first-letter',
  brokerName: `Broker ${name}`,
  to: `privacy@${name}.example.org`,
  subject: `Privacy request ${name}`,
  text: `Dear ${name}, delete my data.`,
  byHandOnly: false,
  ...more,
});

export const record = (
  requests: readonly UpstreamRequest[],
  waiting: readonly WaitingLetter[] = [],
  fingerprint: string | undefined = 'fingerprint-1',
): UpstreamRecord => ({ fingerprint, requests, waiting, mailRead: [] });
