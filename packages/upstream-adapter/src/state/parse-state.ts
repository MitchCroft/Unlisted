import { asRequestRef } from '@unlisted/core';
import { DamagedStateError } from './errors.js';
import type { QueuedMail, RequestView, UpstreamStateView } from './state-view.js';

type JsonRecord = Readonly<Record<string, unknown>>;

/**
 * Reads the text of upstream's `state.json`. Unknown keys and missing optional ones are normal. A
 * file that upstream itself could not run from is refused, never read as "nothing sent yet".
 */
export function parseUpstreamState(text: string): UpstreamStateView {
  const state = parseJson(text);
  const brokers = isRecord(state['brokers']) ? state['brokers'] : {};
  const queuedMail = readQueue(state['mail']);
  const answersQueued = new Set(
    queuedMail.filter((mail) => mail.label.startsWith('answer-')).map((mail) => mail.ref),
  );
  const requests = state['requests'] === undefined ? {} : state['requests'];
  if (!isRecord(requests)) throw new DamagedStateError('its requests are not a map');
  return {
    requests: Object.entries(requests).map(([ref, request]) =>
      readRequest(ref, request, brokers, answersQueued.has(ref)),
    ),
    queuedMail,
  };
}

function parseJson(text: string): JsonRecord {
  let state: unknown;
  try {
    state = JSON.parse(text);
  } catch {
    // The parser's own message quotes the file, so it is not passed on.
    throw new DamagedStateError('it is not valid JSON');
  }
  if (!isRecord(state)) throw new DamagedStateError('it does not hold a record');
  return state;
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
  brokers: JsonRecord,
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
    brokerName: brokerName(brokers[brokerKey]) ?? brokerKey,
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
  return isRecord(broker) && isString(broker['name']) ? broker['name'] : undefined;
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isForm = (value: unknown): value is 'form' => value === 'form';
const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);
const isEpochSeconds = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0 && !Number.isNaN(new Date(value * 1000).getTime());
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
