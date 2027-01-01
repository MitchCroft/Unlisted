import {
  UnreadableMessageError,
  asEventId,
  asJobId,
  asPersonId,
  isEventKind,
  isMessageTime,
  readPayload,
  type EventKind,
  type EventPayload,
  type JobId,
  type Message,
  type MessageDamage,
  type MessagePage,
  type PageEnd,
} from '@unlisted/core';

/** Whatever is in the columns of a message. Times are dates, and a payload is no text any more. */
export type MessageValues = Readonly<
  Record<'id' | 'personId' | 'kind' | 'payload' | 'occurredAt', unknown>
> & {
  /** Anything in `read_at` counts: it says only that the message was read. */
  readonly isRead: boolean;
};

const isText = (value: unknown): value is string => typeof value === 'string';
/** Postgres has a time that never comes, and one before all others. */
const isTime = (value: unknown): value is Date => value instanceof Date && isMessageTime(value);

/** Fails with an `UnreadableMessageError` for a value that the app cannot have written. */
export function toMessage(row: MessageValues): Message {
  const { id, personId, kind, payload: stored, occurredAt, isRead } = row;
  const damaged = (column: string): never => {
    throw new UnreadableMessageError(`event.${column}`);
  };
  if (!isText(id)) return damaged('id');
  if (!isText(personId)) return damaged('person_id');
  if (!isEventKind(kind)) return damaged('kind');
  if (!isTime(occurredAt)) return damaged('occurred_at');
  const payload = readPayload(kind, stored) ?? damaged('payload');
  return { id: asEventId(id), personId: asPersonId(personId), kind, payload, occurredAt, isRead };
}

/** Undefined when the work goes on again, and when nobody can tell. */
export function holdFrom({
  payload,
  occurredAt,
}: Pick<MessageValues, 'payload' | 'occurredAt'>): { readonly since: Date } | undefined {
  const its = readPayload('work_on_hold', payload);
  return its === undefined || its.over === true || !isTime(occurredAt)
    ? undefined
    : { since: occurredAt };
}

/** What each job brought. `rows` are events of this kind. */
export const toBrought = (
  kind: EventKind,
  rows: readonly Readonly<Record<'jobId' | 'payload', unknown>>[],
): ReadonlyMap<JobId, EventPayload> =>
  new Map(
    rows.flatMap(({ jobId, payload: stored }) => {
      const payload = readPayload(kind, stored);
      return isText(jobId) && payload !== undefined ? [[asJobId(jobId), payload]] : [];
    }),
  );

const placeOf = ({ id, occurredAt }: MessageValues): PageEnd | undefined =>
  isText(id)
    ? { id: asEventId(id), occurredAt: isTime(occurredAt) ? occurredAt : undefined }
    : undefined;

/** `rows` are newest first, with one more than fits if there is an older one. */
export function toPage(
  rows: readonly MessageValues[],
  atMost: number,
  unread: number,
): MessagePage {
  const messages: Message[] = [];
  const damaged: MessageDamage[] = [];
  const page = rows.slice(0, atMost);
  for (const row of page) {
    try {
      messages.push(toMessage(row));
    } catch (error) {
      if (!(error instanceof UnreadableMessageError)) throw error;
      damaged.push({ id: placeOf(row)?.id, place: error.place });
    }
  }
  const places = page.flatMap((row) => placeOf(row) ?? []);
  const [newest] = places.flatMap(({ id, occurredAt }) => (occurredAt ? [{ id, occurredAt }] : []));
  const after = rows.length > atMost ? places.at(-1) : undefined;
  return { messages, damaged, unread, newest, after };
}
