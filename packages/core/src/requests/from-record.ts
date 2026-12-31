import type { RequestRef } from '../ids.js';
import type { UpstreamRecord, UpstreamRequest } from '../ports/upstream.js';
import type { KeptLetter, KnownRequest } from './request.js';

/** What the app stores of one read of upstream's record. */
export interface ReadRequests {
  readonly requests: readonly KnownRequest[];
  readonly waiting: UpstreamRecord['waiting'];
  /** The last letter of each request that went, where upstream still has it. */
  readonly sent: readonly KeptLetter[];
  /** What tells which letters went. It is only compared, and not stored. */
  readonly went: ReadonlyMap<RequestRef, WhatWent>;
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
    waiting: waiting.map((letter) => ({
      ref: letter.ref,
      ...given({ followUp: letter.followUp }),
      kind: letter.kind,
      brokerName: storable(letter.brokerName),
      to: storable(letter.to),
      subject: storable(letter.subject),
      text: storable(letter.text),
      byHandOnly: letter.byHandOnly,
    })),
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
  };
}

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
    }),
  };
}

/**
 * Postgres refuses to store the character with the number 0 and half of a pair of characters, both of
 * which a mail can hold. What stands in their place is what a browser shows for them.
 */
function storable<Text extends string | undefined>(text: Text): Text;
function storable(text: string | undefined): string | undefined {
  return text?.replaceAll('\0', '\uFFFD').replace(/\p{Surrogate}/gu, '\uFFFD');
}

/** The fields that have a value. */
function given<Fields extends object>(
  fields: Fields,
): { [Key in keyof Fields]?: Exclude<Fields[Key], undefined> } {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
  return Object.fromEntries(entries) as ReturnType<typeof given<Fields>>;
}
