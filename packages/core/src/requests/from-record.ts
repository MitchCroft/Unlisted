import type { RequestRef } from '../ids.js';
import type {
  PerhapsNotSent,
  ReplyLogLine,
  UpstreamRecord,
  UpstreamRequest,
} from '../ports/upstream.js';
import type { KeptLetter, KnownRequest } from './request.js';
import { storable, storedLetter } from './stored-text.js';

/** What the app stores of one read of upstream's record. */
export interface ReadRequests {
  readonly requests: readonly KnownRequest[];
  readonly waiting: UpstreamRecord['waiting'];
  /** The last letter of each request that went, where upstream still has it. */
  readonly sent: readonly KeptLetter[];
  /** What tells which letters went. It is only compared, and not stored. */
  readonly went: ReadonlyMap<RequestRef, WhatWent>;
  /** What tells which replies came. It is only compared, and not stored here. */
  readonly replied: ReadonlyMap<RequestRef, readonly ReplyLogLine[]>;
  /** The letters that may only have been taken for sent. `withNotSent` finds out. */
  readonly perhapsNotSent: ReadonlyMap<RequestRef, PerhapsNotSent>;
  /** What tells with which details the texts were written. `withDetails` finds out. */
  readonly details: ReadonlyMap<RequestRef, NonNullable<UpstreamRequest['details']>>;
  readonly setAside: ReadonlyMap<RequestRef, NonNullable<UpstreamRequest['setAside']>>;
}

export type WhatWent = Required<Pick<UpstreamRequest, 'letterIds' | 'wentLines'>>;

/**
 * Takes what the app knows by name, so that a field that a later upstream adds goes nowhere. The order
 * is that of the references, as it is stored.
 */
export function fromRecord({ requests, waiting }: UpstreamRecord): ReadRequests {
  const byHand = new Set(waiting.filter(({ byHandOnly }) => byHandOnly).map(({ ref }) => ref));
  return {
    requests: requests
      .map((request) => knownRequest(request, byHand.has(request.ref)))
      .sort((a, b) => (a.ref < b.ref ? -1 : 1)),
    waiting: waiting.map(storedLetter),
    sent: requests.flatMap(({ ref, brokerName, sentLetter }) =>
      sentLetter === undefined || sentLetter === 'unknown'
        ? []
        : [
            {
              ref,
              kind: 'first-letter' as const,
              brokerName: storable(brokerName),
              ...given({ subject: storable(sentLetter.subject) }),
              text: storable(sentLetter.text),
            },
          ],
    ),
    went: new Map(
      requests.map(({ ref, letterIds = [], wentLines = [] }) => [
        ref,
        { letterIds: letterIds.map((id) => storable(id)), wentLines },
      ]),
    ),
    replied: new Map(requests.map(({ ref, replyLines = [] }) => [ref, replyLines])),
    details: new Map(
      requests.flatMap(({ details, ref }) =>
        details === undefined ? [] : [[ref, storableDetails(details)] as const],
      ),
    ),
    setAside: new Map(
      requests.flatMap(({ ref, setAside }) =>
        setAside === undefined ? [] : [[ref, setAside] as const],
      ),
    ),
    perhapsNotSent: new Map(
      requests.flatMap(({ ref, perhapsNotSent }) =>
        perhapsNotSent === undefined ? [] : [[ref, storableOf(perhapsNotSent)] as const],
      ),
    ),
  };
}

const storableDetails = ({
  now,
  texts,
  subject,
}: NonNullable<UpstreamRequest['details']>): NonNullable<UpstreamRequest['details']> => ({
  now,
  texts: texts.map((text) => ({
    ...text,
    ...(text.followUp === undefined ? {} : { followUp: storable(text.followUp) }),
  })),
  ...(subject && { subject }),
});

const storableOf = ({ letter, ...rest }: PerhapsNotSent): PerhapsNotSent => ({
  ...rest,
  ...(letter && {
    letter: {
      to: storable(letter.to),
      subject: storable(letter.subject),
      text: storable(letter.text),
    },
  }),
});

function knownRequest(request: UpstreamRequest, byHandOnly: boolean): KnownRequest {
  const log = request.log.map((line) => storable(line));
  return {
    ref: request.ref,
    brokerKey: storable(request.brokerKey),
    brokerName: storable(request.brokerName),
    ownPhoneCompany: request.ownPhoneCompany,
    state: storable(request.state),
    via: request.via,
    answer: request.answer,
    reminder: request.reminder,
    sendRefused: request.sendRefused,
    byHandOnly,
    log,
    ...given({
      law: storable(request.law),
      sentAt: request.sentAt,
      dueAt: request.dueAt,
      reminderAfterDays: request.reminderAfterDays,
      remindedAt: request.remindedAt,
      noticeDueAt: request.noticeDueAt,
      lastEvent: log.at(-1),
      theirRef: storable(request.theirRef),
      bouncedTo: storable(request.bouncedTo),
      formText: storable(request.formText),
      lastLetterId: storable(request.letterIds?.at(-1)),
      noLongerHandled: request.noLongerHandled,
    }),
  };
}

/** The fields that have a value. */
function given<Fields extends object>(
  fields: Fields,
): { [Key in keyof Fields]?: Exclude<Fields[Key], undefined> } {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
  return Object.fromEntries(entries) as ReturnType<typeof given<Fields>>;
}
