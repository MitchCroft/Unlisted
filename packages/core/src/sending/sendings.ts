import type { AccessService, Actor } from '../access/authorise.js';
import { asAuditEntryId } from '../audit/audit-entry.js';
import { asJobId, asSendId, type PersonId, type SendId } from '../ids.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { MailConnectionDetails } from '../ports/credential-repository.js';
import type { PersonRepository } from '../ports/person-repository.js';
import type { RequestRepository } from '../ports/request-repository.js';
import type {
  Answer,
  AnswerResult,
  ApproveResult,
  JobToQueue,
  SendingRepository,
} from '../ports/sending-repository.js';
import type { TextHash } from '../ports/text-hash.js';
import type { LetterId, WaitingLetter } from '../ports/upstream.js';
import {
  approvalFingerprint,
  connectionFingerprint,
  consentFingerprint,
  fingerprintOf,
  isFingerprint,
} from './fingerprints.js';
import { idOf } from './end-of-send.js';
import { letterName, type ApprovedLetter, type LetterPart } from './sending.js';

export interface SendingsParts {
  readonly access: AccessService;
  readonly people: Pick<PersonRepository, 'find'>;
  /** `CredentialStore` has it. */
  readonly mailboxes: {
    listMailConnections(personId: PersonId): Promise<readonly MailConnectionDetails[]>;
  };
  readonly requests: Pick<RequestRepository, 'load'>;
  readonly sendings: Pick<SendingRepository, 'approve' | 'answer' | 'find'>;
  readonly hash: TextHash;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/** A letter as the page showed it. */
export interface ShownOnPage extends LetterId {
  readonly fingerprint: string;
}

/** What the page sends back when somebody presses "Send". */
export interface WhatWasShown {
  /** `StoredRequests.lettersVersion`. */
  readonly listVersion: string;
  /** `Person.profileVersion`. */
  readonly profileVersion: number;
  /** `letters` and `setAside` together are every letter but those with `byHandOnly`. */
  readonly letters: readonly ShownOnPage[];
  readonly setAside: readonly ShownOnPage[];
  /** The agreement that counted then, from `consentFingerprint`. */
  readonly consent: string;
  /** The mailbox that was connected then, from `connectionFingerprint`. */
  readonly mailbox: string;
  readonly sendAllTheSame: boolean;
}

/** Why somebody cannot decide about sending for this person. */
export type WhoMayNot = 'no_such_person' | 'no_access' | 'insufficient_right' | 'only-the-owner';

export type SendResponse =
  | { readonly ok: true; readonly sendId: SendId }
  | {
      readonly ok: false;
      readonly reason:
        WhoMayNot | 'no-consent' | 'nothing-to-send' | 'look-again' | 'open-question';
    }
  /** A second press. `sendId` is the send of the first. */
  | { readonly ok: false; readonly reason: 'on-their-way'; readonly sendId: SendId };

export type AnswerResponse =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: WhoMayNot | Exclude<AnswerResult, 'answered'> };

/**
 * What a person decides about sending: that the letters on the page go, and what became of those that
 * nobody knows about. Only the owner of the person can do either (until #356). It sends nothing itself.
 *
 * It does not limit how often somebody asks. The database lets a person have one send at a time.
 */
export class Sendings {
  constructor(private readonly parts: SendingsParts) {}

  /** Throws only the errors of the database. */
  async approve(actor: Actor, personId: PersonId, shown: WhatWasShown): Promise<SendResponse> {
    const { clock, hash, ids, people, requests, sendings } = this.parts;
    const refusal = await this.refusal(actor, personId);
    if (refusal !== undefined) return { ok: false, reason: refusal };
    const person = await people.find(personId);
    const stored = await requests.load(personId);
    if (person === undefined || stored === undefined)
      return { ok: false, reason: 'no_such_person' };
    if (person.consent === undefined) return { ok: false, reason: 'no-consent' };
    if (shown.letters.length === 0) return { ok: false, reason: 'nothing-to-send' };
    const { lettersVersion, waiting, damaged } = stored;
    const letters = this.approvedLetters(waiting, shown);
    const isSame =
      damaged.waiting.length === 0 &&
      lettersVersion === shown.listVersion &&
      person.profileVersion === shown.profileVersion;
    if (letters === undefined || !isSame) return { ok: false, reason: 'look-again' };
    // One that was given again since is another one. The person has not seen what it is about.
    const consent = consentFingerprint(person.consent, hash);
    const isKnown = isFingerprint(shown.mailbox) && shown.consent === consent;
    if (!isKnown || !(await this.isConnected(personId, shown.mailbox))) {
      return { ok: false, reason: 'look-again' };
    }

    const sendId = asSendId(ids.newId());
    const approval = {
      id: sendId,
      personId,
      letters,
      listVersion: shown.listVersion,
      profileVersion: shown.profileVersion,
      consent,
      mailbox: shown.mailbox,
      sendAllTheSame: shown.sendAllTheSame,
      approvedBy: actor.accountId,
      approvedAt: clock.now(),
    };
    const saved = await this.saved(
      personId,
      sendId,
      sendings.approve(
        { ...approval, fingerprint: approvalFingerprint(approval, hash) },
        this.newJob(actor),
        {
          id: asAuditEntryId(ids.newId()),
          personId,
          accountId: actor.accountId,
          action: 'batch-approved',
          details: { letters: shown.letters.length },
        },
      ),
    );
    switch (saved.result) {
      case 'approved':
        return { ok: true, sendId };
      case 'on-their-way':
        return { ok: false, reason: 'on-their-way', sendId: saved.sendId };
      case 'no-such-person':
        return { ok: false, reason: 'no_such_person' };
      default:
        return { ok: false, reason: saved.result };
    }
  }

  /** What became of letters that nobody knows about. Throws only the errors of the database. */
  async answer(
    actor: Actor,
    personId: PersonId,
    { sendId, letters, said }: Omit<Answer, 'at'>,
  ): Promise<AnswerResponse> {
    const { clock, ids, sendings } = this.parts;
    const refusal = await this.refusal(actor, personId);
    if (refusal !== undefined) return { ok: false, reason: refusal };
    const names = new Set(letters.map(letterName));
    const result = await sendings.answer(
      personId,
      { sendId, letters: letters.map(idOf), said, at: clock.now() },
      this.newJob(actor),
      {
        id: asAuditEntryId(ids.newId()),
        personId,
        accountId: actor.accountId,
        action: 'letters-in-doubt-answered',
        details: { said, letters: names.size },
      },
    );
    return result === 'answered' ? { ok: true } : { ok: false, reason: result };
  }

  /** Whether this mailbox is still there as it was shown. */
  private async isConnected(personId: PersonId, mailbox: string): Promise<boolean> {
    const connections = await this.parts.mailboxes.listMailConnections(personId);
    return connections.some((each) => connectionFingerprint(each, this.parts.hash) === mailbox);
  }

  private async refusal(actor: Actor, personId: PersonId): Promise<WhoMayNot | undefined> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return decision.reason;
    return decision.via === 'owner' ? undefined : 'only-the-owner';
  }

  /** Undefined when the page did not show exactly the letters that wait, each once. */
  private approvedLetters(
    waiting: readonly WaitingLetter[],
    { letters, setAside }: WhatWasShown,
  ): readonly ApprovedLetter[] | undefined {
    const parts = new Map<string, { readonly part: LetterPart; readonly fingerprint: string }>();
    for (const { fingerprint, ...letter } of letters) {
      parts.set(letterName(letter), { part: 'send', fingerprint });
    }
    for (const { fingerprint, ...letter } of setAside) {
      parts.set(letterName(letter), { part: 'set-aside', fingerprint });
    }
    const named = waiting.filter(({ byHandOnly }) => !byHandOnly);
    if (parts.size !== letters.length + setAside.length || parts.size !== named.length) {
      return undefined;
    }
    const approved = waiting.map((letter): ApprovedLetter | undefined => {
      const { brokerName, byHandOnly, kind } = letter;
      const fingerprint = fingerprintOf(letter, this.parts.hash);
      const shown = byHandOnly
        ? { part: 'by-hand' as const, fingerprint }
        : parts.get(letterName(letter));
      if (shown?.fingerprint !== fingerprint) return undefined;
      return { ...idOf(letter), kind, brokerName, ...shown };
    });
    const known = approved.filter((letter) => letter !== undefined);
    return known.length === waiting.length ? known : undefined;
  }

  private newJob({ accountId }: Actor): JobToQueue {
    const { clock, ids } = this.parts;
    return { id: asJobId(ids.newId()), requestedBy: accountId, createdAt: clock.now() };
  }

  /** It may have been saved, with only the answer lost. Told that it failed, people would press again. */
  private async saved(
    personId: PersonId,
    sendId: SendId,
    saving: Promise<ApproveResult>,
  ): Promise<ApproveResult> {
    try {
      return await saving;
    } catch (error) {
      const there = await this.parts.sendings.find(personId, sendId).catch(() => undefined);
      if (there === undefined) throw error;
      return { result: 'approved' };
    }
  }
}
