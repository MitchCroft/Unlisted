import {
  statusOf,
  waitsToBeRead,
  wordingIdOf,
  type AccessService,
  type Accounts,
  type AccountId,
  type Actor,
  type Clock,
  type ConsentAnswer,
  type ConsentFor,
  type KeptBackReminders,
  type Mailboxes,
  type MayDo,
  type People,
  type Person,
  type PersonAnswer,
  type PersonId,
  type PersonLine,
  type RecordedConsent,
  type KeptFor,
  type Replies,
  type ReplyTexts,
  type RequestRef,
  type RequestRepository,
  type SetUpStep,
} from '@unlisted/core';
import type { CountedLetters } from '../requests/counted-letters.js';
import { asksNothing } from '../requests/request-lines.js';
import type { KnownPlaces } from './known-places.js';

export interface PersonAnswersParts {
  readonly access: AccessService;
  readonly accounts: Pick<Accounts, 'find'>;
  readonly people: Pick<People, 'listConsents'>;
  readonly mailboxes: Pick<Mailboxes, 'isConnected' | 'sendsByHand'>;
  readonly replies: Pick<Replies, 'keptFor' | 'list' | 'replyTexts'>;
  readonly requests: Pick<RequestRepository, 'list'>;
  readonly keptBackReminders: Pick<KeptBackReminders, 'of'>;
  readonly countedLetters: Pick<CountedLetters, 'of'>;
  readonly places: KnownPlaces;
  readonly clock: Clock;
}

/**
 * What the pages get to know about a person, for somebody whom `People` has let see them. Each answer is
 * chosen field by field, and never a whole stored record.
 */
export class PersonAnswers {
  constructor(private readonly parts: PersonAnswersParts) {}

  async line(actor: Actor, person: Person): Promise<PersonLine> {
    const { id, displayName, consent } = person;
    return {
      id,
      displayName,
      mayDo: await this.mayDo(actor, id),
      setUp: await this.setUp(person),
      hasConsent: consent !== undefined,
      givenFor: consent?.givenFor ?? (await this.newestGivenFor(actor, id)),
      needsYou: await this.needsYou(actor, id),
    };
  }

  async person(actor: Actor, person: Person): Promise<PersonAnswer> {
    const { consent, profile, profileVersion, startingSet, workContacts } = person;
    return {
      ...(await this.line(actor, person)),
      details: profile,
      detailsVersion: profileVersion,
      wordingId: consent && wordingIdOf(consent),
      startingSet,
      workContacts,
      hasLetters: this.parts.places.of(profile)?.hasLetters ?? false,
      replyTexts: await this.replyTexts(actor, person.id),
      textsKeptFor: await this.textsKeptFor(actor, person.id),
    };
  }

  /** Newest first, with names in place of the ids of accounts. */
  async consents(consents: readonly RecordedConsent[]): Promise<readonly ConsentAnswer[]> {
    const ids = consents.flatMap(({ givenBy, takenBack }) => [
      givenBy,
      ...(takenBack === undefined ? [] : [takenBack.by]),
    ]);
    const names = new Map<AccountId, string | undefined>();
    for (const id of new Set(ids)) {
      names.set(id, (await this.parts.accounts.find(id))?.displayName);
    }
    return consents
      .map(({ givenBy, givenAt, givenFor, wording, takenBack }) => ({
        givenBy: names.get(givenBy),
        givenAt: givenAt.toISOString(),
        givenFor,
        wording,
        takenBack: takenBack && { by: names.get(takenBack.by), at: takenBack.at.toISOString() },
      }))
      .reverse();
  }

  async mayDo(actor: Actor, personId: PersonId): Promise<MayDo> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return 'view';
    return decision.via === 'owner' ? 'everything' : 'manage';
  }

  private async newestGivenFor(actor: Actor, personId: PersonId): Promise<ConsentFor | undefined> {
    const result = await this.parts.people.listConsents(actor, personId);
    return result.ok ? result.consents.at(-1)?.givenFor : undefined;
  }

  /**
   * What is missing. The choices after the mailbox have an answer from the beginning, so nothing says whether
   * somebody has looked at them, and this stays at the first of them until the set-up is finished.
   */
  private async setUp({ id, profile, consent, isSetUp }: Person): Promise<SetUpStep> {
    if (profile === undefined) return 'details';
    if (consent === undefined) return 'consent';
    if (isSetUp) return 'none';
    const { mailboxes } = this.parts;
    const isChosen = (await mailboxes.isConnected(id)) || (await mailboxes.sendsByHand(id));
    return isChosen ? 'reply-texts' : 'mailbox';
  }

  /**
   * A request that is damaged is not counted: the next look at upstream's record repairs it. Nothing repairs
   * a reply, so one that nobody has read counts where its request asks for nothing else, as in `lineOf`.
   */
  private async needsYou(actor: Actor, personId: PersonId): Promise<number> {
    const { clock, countedLetters, keptBackReminders, places, replies, requests } = this.parts;
    const received = await replies.list(actor, personId);
    const counted = await countedLetters.of(personId, received.ok ? received.replies : []);
    const context = {
      now: clock.now(),
      regulatorOf: places.regulatorOf,
      // Nothing sends by itself yet, so what waits always waits for somebody.
      autopilotSendsIt: false,
      keptBack: await keptBackReminders.of(personId),
      // Only the group of a request counts here, and that is the same for everybody.
      isOwner: false,
      counted: counted.requests,
    };
    const waiting = new Set<RequestRef>();
    const quiet = new Set<RequestRef>();
    for (const request of (await requests.list(personId)).requests) {
      const status = statusOf(request, context);
      if (status.kind === 'mapped' && status.bucket === 'needs_you') waiting.add(request.ref);
      if (asksNothing(status)) quiet.add(request.ref);
    }
    if (received.ok) {
      for (const reply of received.replies) if (waitsToBeRead(reply)) waiting.add(reply.ref);
      for (const { isRead, ref } of received.damaged) {
        if (ref !== undefined && isRead !== true && quiet.has(ref)) waiting.add(ref);
      }
    }
    return waiting.size;
  }

  /** When nobody can tell, the app fetches and keeps none either. The log has it. */
  private async replyTexts(actor: Actor, personId: PersonId): Promise<ReplyTexts> {
    const chosen = await this.parts.replies.replyTexts(actor, personId);
    return chosen.ok ? chosen.replyTexts : 'nothing';
  }

  /** When nobody can tell, no text goes. The log has it. */
  private async textsKeptFor(actor: Actor, personId: PersonId): Promise<KeptFor | undefined> {
    const chosen = await this.parts.replies.keptFor(actor, personId);
    return chosen.ok ? chosen.keptFor : undefined;
  }
}
