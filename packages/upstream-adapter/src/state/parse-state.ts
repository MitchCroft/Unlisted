import { asRequestRef } from '@unlisted/core';
import { DamagedStateError } from './errors.js';
import { isRecord, isString, isStrings, own, parseJsonRecord, type JsonRecord } from './json.js';
import type { QueuedMail, RequestView, UpstreamStateView } from './state-view.js';
import { LONGEST_NAME, nameAsUpstreamUses } from './upstream-text.js';

/**
 * Reads the text of upstream's `state.json`. Unknown keys and missing optional ones are normal. A
 * file that upstream itself could not run from is refused, never read as "nothing sent yet".
 */
export const parseUpstreamState = (text: string): UpstreamStateView =>
  viewState(parseJsonRecord(text));

export function viewState(state: JsonRecord): UpstreamStateView {
  const brokers = isRecord(state['brokers']) ? state['brokers'] : {};
  const names = new Map<string, string | undefined>();
  /** Read once for each broker, because many requests can be for one. */
  const nameOf = (brokerKey: string): string => {
    if (!names.has(brokerKey)) names.set(brokerKey, brokerName(own(brokers, brokerKey)));
    return names.get(brokerKey) ?? brokerKey;
  };
  const queuedMail = readQueue(state['mail']);
  const answersQueued = new Set(
    queuedMail.filter((mail) => mail.label.startsWith('answer-')).map((mail) => mail.ref),
  );
  const requests = state['requests'] === undefined ? {} : state['requests'];
  if (!isRecord(requests)) throw new DamagedStateError('its requests are not a map');
  return {
    requests: Object.entries(requests).map(([ref, request]) =>
      readRequest(ref, request, nameOf, answersQueued.has(ref)),
    ),
    queuedMail,
  };
}

function readQueue(mail: unknown): QueuedMail[] {
  if (mail === undefined) return [];
  if (!Array.isArray(mail)) throw new DamagedStateError('its mail queue is not a list');
  return mail.map((item: unknown) => {
    const fields = new Fields(item, 'a queued mail');
    return {
      ref: fields.required('ref'),
      label: fields.required('label'),
      ...present('subject', fields.take('subject', isString)),
      ...present('body', fields.take('body', isString)),
      extra: fields.rest(),
    };
  });
}

function readRequest(
  ref: string,
  request: unknown,
  nameOf: (brokerKey: string) => string,
  answerQueued: boolean,
): RequestView {
  const fields = new Fields(request, 'a request');
  const brokerKey = fields.required('broker');
  const state = fields.required('state');
  // Upstream writes `via` only for forms, and leaves it out of a request made by email.
  const via = fields.take('via', isForm) ?? (fields.has('via') ? 'unknown' : 'email');
  fields.take('ref', (value) => value === ref);
  return {
    ref: asRequestRef(ref),
    brokerKey,
    brokerName: nameOf(brokerKey),
    state,
    via,
    ...present('law', fields.take('law', isString)),
    ...present('subject', fields.take('subject', isString)),
    ...present('body', fields.take('body', isString)),
    ...present('emailBody', fields.take('email_body', isString)),
    ...present('draftPath', fields.take('draft', isString)),
    ...present('theirRef', fields.take('their_ref', isString)),
    ...present('bouncedTo', fields.take('bounced_to', isString)),
    ...present('formPrevious', fields.take('form_previous', isString)),
    ...present('sentAt', fields.date('sent_at')),
    ...present('dueAt', fields.date('due_at')),
    ...present('remindedAt', fields.date('reminded')),
    ...present('noticeDueAt', fields.date('notice_due')),
    answers: fields.take('answers', isStrings) ?? [],
    log: fields.take('log', isStrings) ?? [],
    sentIds: fields.take('sent_ids', isStrings) ?? [],
    sendRefused: fields.take('send_refused', isBoolean) ?? false,
    answerQueued,
    hasFormSheet: via === 'form',
    extra: fields.rest(),
  };
}

/** One record's keys. What is not taken, or is not of the type asked for, stays in `rest`. */
class Fields {
  private readonly remaining: Map<string, unknown>;

  constructor(
    source: unknown,
    private readonly what: string,
  ) {
    if (!isRecord(source)) throw new DamagedStateError(`${what} is not a record`);
    this.remaining = new Map(Object.entries(source));
  }

  has(key: string): boolean {
    return this.remaining.has(key);
  }

  take<T>(key: string, is: (value: unknown) => value is T): T | undefined;
  take(key: string, is: (value: unknown) => boolean): unknown;
  take(key: string, is: (value: unknown) => boolean): unknown {
    const value = this.remaining.get(key);
    if (!is(value)) return undefined;
    this.remaining.delete(key);
    return value;
  }

  /** A key upstream itself cannot work without. */
  required(key: string): string {
    const value = this.take(key, isString);
    if (value === undefined) throw new DamagedStateError(`${this.what} has no ${key}`);
    return value;
  }

  /** Upstream's times are whole epoch seconds, with 0 for "not yet". */
  date(key: string): Date | undefined {
    const seconds = this.take(key, isEpochSeconds);
    return seconds ? new Date(seconds * 1000) : undefined;
  }

  rest(): JsonRecord {
    return Object.fromEntries(this.remaining);
  }
}

function present<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

function brokerName(broker: unknown): string | undefined {
  const name = isRecord(broker) ? own(broker, 'name') : undefined;
  if (!isString(name)) return undefined;
  if (name.length > LONGEST_NAME)
    throw new DamagedStateError('a broker has a name that is too long');
  return nameAsUpstreamUses(name);
}

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isForm = (value: unknown): value is 'form' => value === 'form';
const isEpochSeconds = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0 && !Number.isNaN(new Date(value * 1000).getTime());
