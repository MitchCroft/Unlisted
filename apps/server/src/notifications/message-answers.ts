import {
  EVENT_SEVERITY,
  UnreadablePersonError,
  asEventId,
  requestsIn,
  whyJobFailed,
  whyRoundFailed,
  type Actor,
  type Message,
  type MessageAnswer,
  type MessageRequest,
  type Messages,
  type MessagesAnswer,
  type People,
  type PersonId,
  type PersonRepository,
  type RequestLine,
} from '@unlisted/core';
import type { RequestAnswers } from '../requests/request-answers.js';

export interface MessageAnswersParts {
  readonly messages: Messages;
  readonly people: Pick<People, 'find'>;
  readonly requestAnswers: Pick<RequestAnswers, 'requests'>;
  /** Only for the name in a message for admins, who may not see the person otherwise. */
  readonly personRepository: Pick<PersonRepository, 'find'>;
}

export interface MessagesWanted {
  readonly show?: 'unread';
  readonly after?: string;
  readonly afterTime?: string;
}

type Opened =
  | { readonly ok: true; readonly message: MessageAnswer }
  | { readonly ok: false; readonly reason: 'no-such-message' | 'unreadable' };

/** What the answers about one person need. */
interface About {
  readonly name: string | undefined;
  readonly lines: ReadonlyMap<string, RequestLine>;
}

/**
 * The message centre, as the pages see it. `Messages` decides who may see what. What is stored has no names, so
 * they are looked up here each time, by the access checks that every page about the person has.
 */
export class MessageAnswers {
  constructor(private readonly parts: MessageAnswersParts) {}

  /** Undefined when `after` is not in the list any more. */
  async list(
    actor: Actor,
    { show, after, afterTime }: MessagesWanted,
  ): Promise<MessagesAnswer | undefined> {
    const occurredAt = afterTime === undefined ? undefined : new Date(afterTime);
    const page = await this.parts.messages.list(actor, {
      onlyUnread: show === 'unread',
      ...(after === undefined ? {} : { after: { id: asEventId(after), occurredAt } }),
    });
    if (page === undefined) return undefined;
    const { damaged, newest, unread, after: next } = page;
    return {
      messages: await this.answers(actor, page.messages),
      unread,
      damaged: damaged.length,
      newest: newest && { id: newest.id, at: newest.occurredAt.toISOString() },
      after: next && {
        id: next.id,
        ...(next.occurredAt === undefined ? {} : { at: next.occurredAt.toISOString() }),
      },
    };
  }

  unread(actor: Actor): Promise<number> {
    return this.parts.messages.unread(actor);
  }

  async open(actor: Actor, id: string): Promise<Opened> {
    const opened = await this.parts.messages.open(actor, asEventId(id));
    if (!opened.ok) return opened;
    const [message] = await this.answers(actor, [opened.message]);
    return message === undefined ? { ok: false, reason: 'no-such-message' } : { ok: true, message };
  }

  /** False when there is no such message for this account. */
  async mark(actor: Actor, id: string, as: 'read' | 'unread'): Promise<boolean> {
    return (await this.parts.messages.mark(actor, asEventId(id), as)).ok;
  }

  async markAll(
    actor: Actor,
    as: 'read' | 'unread',
    newest: { readonly id: string; readonly at: string },
  ): Promise<boolean> {
    const place = { id: asEventId(newest.id), occurredAt: new Date(newest.at) };
    return (await this.parts.messages.markAll(actor, as, place)).ok;
  }

  private async answers(
    actor: Actor,
    messages: readonly Message[],
  ): Promise<readonly MessageAnswer[]> {
    const known = new Map<PersonId, About>();
    const answers: MessageAnswer[] = [];
    for (const message of messages) {
      const { personId, kind } = message;
      // Each person once, and their requests only if a message names some.
      let about: About | undefined;
      if (kind === 'work_on_hold') {
        about = { name: await this.nameForAdmins(personId), lines: new Map() };
      } else {
        about = known.get(personId) ?? (await this.about(actor, personId, messages));
        known.set(personId, about);
      }
      answers.push(toAnswer(message, about));
    }
    return answers;
  }

  private async about(
    actor: Actor,
    personId: PersonId,
    messages: readonly Message[],
  ): Promise<About> {
    const found = await this.parts.people.find(actor, personId);
    const name = found.ok ? found.person.displayName : undefined;
    const namesSome = messages.some(
      (each) => each.personId === personId && requestsIn(each.payload).length > 0,
    );
    const read = namesSome ? await this.parts.requestAnswers.requests(actor, personId) : undefined;
    const lines = read?.ok === true ? read.answer.requests : [];
    return { name, lines: new Map(lines.map((line) => [line.ref, line])) };
  }

  private async nameForAdmins(personId: PersonId): Promise<string | undefined> {
    try {
      return (await this.parts.personRepository.find(personId))?.displayName;
    } catch (error) {
      // The page "On hold" and the one about the person say so, and the log has it from there.
      if (error instanceof UnreadablePersonError) return undefined;
      throw error;
    }
  }
}

/** Field by field, so that nothing new in it is sent without somebody deciding that. */
function toAnswer(
  { id, personId, kind, payload, occurredAt, isRead }: Message,
  { name, lines }: About,
): MessageAnswer {
  const lists: readonly (readonly [about: string, its: unknown])[] = Object.entries(payload);
  const requests = lists.flatMap(([about, its]) =>
    // What is no list says something else, such as why a job failed.
    (Array.isArray(its) ? (its as readonly string[]) : []).flatMap(
      (ref): readonly MessageRequest[] => {
        const line = lines.get(ref);
        return line === undefined
          ? []
          : [{ ref, company: line.company, about, isOpen: isOpen(line) }];
      },
    ),
  );
  const named = new Set(requests.map(({ ref }) => ref));
  return {
    id,
    personId,
    personName: name,
    kind,
    severity: EVENT_SEVERITY[kind],
    at: occurredAt.toISOString(),
    isRead,
    requests,
    unnamed: requestsIn(payload).filter((ref) => !named.has(ref)).length,
    why:
      kind === 'job_failed'
        ? (payload.byItself ? whyRoundFailed : whyJobFailed)(payload.reason)
        : undefined,
  };
}

const isOpen = ({ status, toDo }: RequestLine): boolean =>
  toDo !== undefined || (status.kind === 'mapped' && status.bucket === 'needs_you');
