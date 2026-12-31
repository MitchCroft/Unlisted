import {
  UnreadableMessageError,
  asEventId,
  asPersonId,
  isEventKind,
  readPayload,
  type EventId,
  type Message,
  type MessageDamage,
  type MessagePage,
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
const isTime = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());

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

const idOf = ({ id }: MessageValues): EventId | undefined =>
  isText(id) ? asEventId(id) : undefined;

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
      damaged.push({ id: idOf(row), place: error.place });
    }
  }
  const last = page.findLast((row) => idOf(row) !== undefined);
  const after = rows.length > atMost && last !== undefined ? idOf(last) : undefined;
  return { messages, damaged, unread, after };
}
