import type { AccessService, Actor } from '../access/authorise.js';
import { asAuditEntryId, type NewAuditEntry } from '../audit/audit-entry.js';
import type { MailConnection } from '../credentials/credential-store.js';
import { asJobId, asSendId, type PersonId, type SendId } from '../ids.js';
import { connectedSettings } from '../mailbox/connected-mailbox.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { PersonRepository } from '../ports/person-repository.js';
import type { RequestRepository } from '../ports/request-repository.js';
import type {
  Answer,
  AnswerResult,
  AnswerToList,
  ApproveResult,
  JobToQueue,
  SendingRepository,
} from '../ports/sending-repository.js';
import type { TextHash } from '../ports/text-hash.js';
import type { LetterId, WaitingLetter } from '../ports/upstream.js';
import { saysNoAnswerCame } from '../reading/last-look.js';
import type { RemindersWait } from '../reading/reminders-wait.js';
import type { KeptBackReminders } from '../requests/kept-back-reminders.js';
import { withoutKeptBack } from '../requests/kept-back.js';
import {
  approvalFingerprint,
  connectionFingerprint,
  consentFingerprint,
  fingerprintOf,
  isFingerprint,
} from './fingerprints.js';
import { answersIn, type SaidOfEach } from './changes.js';
import { canBeSetAside } from './goes-again.js';
import { idOf } from './end-of-send.js';
import { letterName, type ApprovedLetter, type LetterPart, type Said } from './sending.js';
import { isAbout, listVersionShown } from './undone-decisions.js';

export interface SendingsParts {
  readonly access: AccessService;
  readonly people: Pick<PersonRepository, 'find'>;
  /** `CredentialStore` has it. */
  readonly mailboxes: {
    listMailConnections(personId: PersonId): Promise<readonly MailConnection[]>;
  };
  readonly requests: Pick<RequestRepository, 'load'>;
  readonly remindersWait: Pick<RemindersWait, 'of'>;
  readonly keptBackReminders: Pick<KeptBackReminders, 'of'>;
  readonly sendings: Pick<
    SendingRepository,
    'approve' | 'answer' | 'answerList' | 'find' | 'listUndone'
  >;
  readonly hash: TextHash;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/** A letter as the page showed it. */
export interface ShownOnPage extends LetterId {
  readonly fingerprint: string;
}

/** One that is to go. */
export interface ShownToSend extends ShownOnPage {
  /**
   * The person said of this very letter that it may arrive twice. It is asked only after an answer with
   * `may-arrive-twice` that names the letter, and counts for this press alone.
   */
  readonly mayArriveTwice?: boolean;
}

/** What the page sends back when somebody presses "Send". */
export interface WhatWasShown {
  /** From `listVersionShown`. */
  readonly listVersion: string;
  /** `Person.profileVersion`. */
  readonly profileVersion: number;
  /**
   * `letters` and `setAside` together are every letter but those with `byHandOnly`, and but reminders that
   * are kept back.
   */
  readonly letters: readonly ShownToSend[];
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
        | WhoMayNot
        | 'no-consent'
        | 'nothing-to-send'
        | 'look-again'
        | 'open-question'
        /** Upstream is being told what somebody said about letters. */
        | 'still-telling'
        /** It is the one that was shown, and has not passed its test, or needs another password. */
        | 'mailbox-not-ready'
        /**
         * A reminder or a final notice is among them, and the last look for replies failed. They go after a
         * look that works, without that letter, or once the person has looked themselves (`MailboxLooks`).
         */
        | 'look-failed';
    }
  /**
   * Somebody said before that these went, and the removal tool still has them waiting: the question was closed,
   * or marking them did not work. They go only when the person says so of each of them (`ShownToSend.mayArriveTwice`).
   */
  | {
      readonly ok: false;
      readonly reason: 'may-arrive-twice';
      readonly letters: readonly LetterId[];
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
    const { clock, hash, ids, keptBackReminders, people, remindersWait, requests, sendings } =
      this.parts;
    const refusal = await this.refusal(actor, personId);
    if (refusal !== undefined) return { ok: false, reason: refusal };
    const person = await people.find(personId);
    const stored = await requests.load(personId);
    if (person === undefined || stored === undefined)
      return { ok: false, reason: 'no_such_person' };
    if (person.consent === undefined) return { ok: false, reason: 'no-consent' };
    if (shown.letters.length === 0) return { ok: false, reason: 'nothing-to-send' };
    const { lettersVersion, damaged } = stored;
    // As the page showed them.
    const waiting = withoutKeptBack(stored.waiting, await keptBackReminders.of(personId));
    const letters = this.approvedLetters(waiting, shown);
    const undone = (await sendings.listUndone(personId)).filter((each) =>
      waiting.some((letter) => isAbout(each, letter)),
    );
    const isSame =
      damaged.waiting.length === 0 &&
      listVersionShown(lettersVersion, undone, hash) === shown.listVersion &&
      person.profileVersion === shown.profileVersion;
    // Upstream would send that one all the same, and no page offers it.
    const isPossible = canBeSetAside(shown.setAside, stored.requests);
    if (letters === undefined || !isSame || !isPossible) return { ok: false, reason: 'look-again' };
    // One that was given again since is another one. The person has not seen what it is about.
    const consent = consentFingerprint(person.consent, hash);
    const isKnown = isFingerprint(shown.mailbox) && shown.consent === consent;
    const mailbox = isKnown ? await this.theMailbox(personId, shown.mailbox) : undefined;
    if (mailbox === undefined) return { ok: false, reason: 'look-again' };
    // The job asks the same once more, of what it reads together with the password.
    if (connectedSettings(mailbox) === undefined) return { ok: false, reason: 'mailbox-not-ready' };
    const isAnyReminder = letters.some((each) => each.part === 'send' && saysNoAnswerCame(each));
    if (isAnyReminder && (await remindersWait.of(personId))) {
      return { ok: false, reason: 'look-failed' };
    }

    const sendId = asSendId(ids.newId());
    const approval = {
      id: sendId,
      personId,
      letters,
      listVersion: lettersVersion,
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
        {
          mayArriveTwice: shown.letters.filter((each) => each.mayArriveTwice === true).map(idOf),
          undoneShown: undone.map(({ jobId }) => jobId),
        },
      ),
    );
    switch (saved.result) {
      case 'approved':
        return { ok: true, sendId };
      case 'on-their-way':
        return { ok: false, reason: 'on-their-way', sendId: saved.sendId };
      case 'may-arrive-twice':
        return { ok: false, reason: 'may-arrive-twice', letters: saved.letters };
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
    const { clock, sendings } = this.parts;
    const refusal = await this.refusal(actor, personId);
    if (refusal !== undefined) return { ok: false, reason: refusal };
    const names = new Set(letters.map(letterName));
    const result = await sendings.answer(
      personId,
      { sendId, letters: letters.map(idOf), said, at: clock.now() },
      this.newJob(actor),
      this.answeredEntry(actor, personId, said, names.size),
    );
    return result === 'answered' ? { ok: true } : { ok: false, reason: result };
  }

  /**
   * What became of each letter of a list that nobody has said anything about yet, or what counts for each of those
   * of which somebody cannot tell. All of it counts, or nothing. Throws only the errors of the database.
   */
  async answerList(
    actor: Actor,
    personId: PersonId,
    { sendId, about }: Omit<AnswerToList, 'at'>,
  ): Promise<AnswerResponse> {
    const refusal = await this.refusal(actor, personId);
    if (refusal !== undefined) return { ok: false, reason: refusal };
    const result = await this.parts.sendings.answerList(
      personId,
      { sendId, about: namesOnly(about), at: this.parts.clock.now() },
      this.newJob(actor),
      answersIn(about)
        .answers.filter(({ letters }) => letters.length > 0)
        .map(({ letters, said }) => this.answeredEntry(actor, personId, said, letters.length)),
    );
    return result === 'answered' ? { ok: true } : { ok: false, reason: result };
  }

  /** Says nothing about the letters but how many there are. */
  private answeredEntry(
    { accountId }: Actor,
    personId: PersonId,
    said: Said,
    letters: number,
  ): NewAuditEntry {
    return {
      id: asAuditEntryId(this.parts.ids.newId()),
      personId,
      accountId,
      action: 'letters-in-doubt-answered',
      details: { said, letters },
    };
  }

  /** The one that was shown. Undefined when it is not there any more, or is another one by now. */
  private async theMailbox(
    personId: PersonId,
    fingerprint: string,
  ): Promise<MailConnection | undefined> {
    const connections = await this.parts.mailboxes.listMailConnections(personId);
    return connections.find((each) => connectionFingerprint(each, this.parts.hash) === fingerprint);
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
    for (const { fingerprint, mayArriveTwice: _, ...letter } of letters) {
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

const namesOnly = (about: SaidOfEach): SaidOfEach =>
  'send-again' in about
    ? {
        'send-again': about['send-again'].map(idOf),
        'count-as-sent': about['count-as-sent'].map(idOf),
      }
    : {
        went: about.went.map(idOf),
        'did-not-go': about['did-not-go'].map(idOf),
        'cannot-tell': about['cannot-tell'].map(idOf),
      };
