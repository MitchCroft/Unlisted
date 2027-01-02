import type { NewAuditEntry } from '../audit/audit-entry.js';
import type { Happened } from '../events/raise-events.js';
import type { JobId, PersonId, RequestRef } from '../ids.js';
import type { KeptBack } from '../requests/kept-back.js';
import type { KeptLetter, KnownRequest, RequestSummary } from '../requests/request.js';
import { DatabaseError, UNREADABLE_VALUE } from './database-error.js';
import type { WaitingLetter } from './upstream.js';

/** A stored value that is damaged: where it is, and never what it is. */
export interface Damage {
  /** The request that it belongs to. Undefined where that is damaged as well. */
  readonly ref: RequestRef | undefined;
  /** The table and the column, for example `request_view.state`. */
  readonly place: string;
}

/** A damaged row of a request, as a rebuild finds it. */
export interface DamagedRequest extends Damage {
  /** Whether something went for the request, as far as the row still tells. */
  readonly went: boolean;
  /**
   * What an older copy is told by, when the damage is in another part of the row. `ref` is right then as
   * well. Left out when one of the three is not what was saved, and nobody can say which.
   */
  readonly saved?: Pick<KnownRequest, 'sentAt' | 'log'>;
}

/** Something stored about the requests of a person is damaged. Holds no stored value. */
export class UnreadableRequestError extends DatabaseError {
  readonly code = UNREADABLE_VALUE;
  readonly place: string;

  constructor(
    readonly personId: PersonId,
    readonly damage: Damage,
  ) {
    super('What is stored about a request cannot be read');
    this.place = damage.place;
  }
}

/** That a letter waits, without what is in it. */
export type WaitingNote = Pick<WaitingLetter, 'ref' | 'followUp' | 'kind' | 'byHandOnly'>;

export interface RequestList {
  /** When upstream's record was read last. Undefined when it never was, or that is damaged. */
  readonly readAt: Date | undefined;
  /** In the order of their references. The status is not among it: `statusOf` works that out. */
  readonly requests: readonly RequestSummary[];
  /**
   * In the order in which they go. A damaged one is left out, so nobody may approve by this: that is what
   * `listWaiting` is for.
   */
  readonly waiting: readonly WaitingNote[];
  /** What is not in the list because it cannot be read. The next rebuild repairs it. */
  readonly damaged: readonly Damage[];
}

/** One request with everything there is to show about it. */
export interface RequestWithLetters {
  readonly request: KnownRequest;
  /** In the order in which they go. */
  readonly waiting: readonly WaitingLetter[];
  /** What went, oldest first. A letter that is damaged cannot be repaired, but it did go. */
  readonly sent: readonly (KeptLetter | 'unreadable')[];
  readonly damaged: readonly Damage[];
}

/**
 * How the last job left the record in a person's folder. `RecordCheck` compares the record with it before
 * the next job (docs/design.md, isolation rule 7). A fingerprint is `UpstreamRecord.fingerprint`.
 */
export type RecordMark =
  /** The person has had no job, or none has left a record. */
  | { readonly kind: 'none' }
  | { readonly kind: 'left'; readonly fingerprint: string }
  /**
   * This job began, and nobody has noted how it left the record. It is at work, or it was cut off.
   * `before` is the fingerprint that it began with, if there was a record.
   */
  | { readonly kind: 'job'; readonly jobId: JobId; readonly before?: string };

/** `damaged` when what is stored is no mark. */
export type StoredMark = RecordMark | { readonly kind: 'damaged' };

/** Everything that is stored about the requests of a person, for a rebuild. */
export interface StoredRequests {
  /**
   * Another one after each change of the rest, and not of the mark. It says nothing else, and is empty
   * when nothing is stored.
   */
  readonly version: string;
  /**
   * Another one only when an approval of what waits must not count any more: after a change of `waiting`,
   * after another copy was accepted, and whenever something came of a send. It never comes back, and it
   * says nothing else. Empty when nothing was saved yet.
   */
  readonly lettersVersion: string;
  readonly readAt: Date | undefined;
  /**
   * The fingerprint of the record that was read then. Undefined when there was no record, and from before
   * the app noted it. When the last job left another one, the list is not up to date.
   */
  readonly readFrom: string | undefined;
  readonly mark: StoredMark;
  readonly requests: readonly KnownRequest[];
  readonly waiting: readonly WaitingLetter[];
  /** What went, oldest first. */
  readonly sent: readonly KeptLetter[];
  /**
   * The requests that upstream has no checked way for, as they were saved last. They are beside the requests,
   * because what is read of upstream's record does not change them. Left out when there are none.
   */
  readonly notCovered?: ReadonlySet<RequestRef>;
  /**
   * What is left out above because it cannot be read. Among the requests are also those whose reference,
   * sending time or history can be read but is not what was saved: an older copy is told by these three.
   */
  readonly damaged: {
    /** When the record was read. The next save writes it again. */
    readonly record: readonly Damage[];
    readonly requests: readonly DamagedRequest[];
    readonly waiting: readonly Damage[];
    readonly sent: readonly Damage[];
  };
}

/** What a person has to be told of one job. */
export interface News {
  /** One message for each person, kind and job, however often it is told. */
  readonly jobId: JobId;
  /** When that job began. */
  readonly startedAt?: Date;
  /** References of requests, and nothing else: `checkEvent` lets it through. */
  readonly happened: readonly Happened[];
}

/** News that nobody was told yet. */
export interface UntoldNews {
  readonly id: number;
  readonly personId: PersonId;
  /** Undefined when what is stored is damaged. */
  readonly news: News | undefined;
}

/** What one read of upstream's record changes. Everything that is not named here stays as it is. */
export interface RequestChanges {
  readonly readAt: Date;
  /** `UpstreamRecord.fingerprint` of the record that was read. */
  readonly readFrom: string | undefined;
  /** New requests, and what takes the place of the ones stored under the same references. */
  readonly changed: readonly KnownRequest[];
  /** Requests that upstream no longer has. `all` empties the list before `changed` is written. */
  readonly removed: readonly RequestRef[] | 'all';
  /** The whole list, in the order in which they go. Undefined when it is still the same. */
  readonly waiting: readonly WaitingLetter[] | undefined;
  /** Letters to keep besides those that are there. */
  readonly sent: readonly KeptLetter[];
  /** An admin said "use what is there". No approval from before counts, also when the same letters wait. */
  readonly isOtherCopy?: boolean;
  /**
   * What the person has to be told of these changes. It is saved in the same step, so whatever ends the
   * app afterwards, it is neither lost nor worked out a second time.
   */
  readonly news?: News;
}

/**
 * The requests and letters that the app shows. `RequestReadModel` copies them from upstream's record,
 * which stays the source of truth. Only the letters that went are more than a copy: they are never
 * replaced or removed, because upstream forgets some of them.
 *
 * It does not check who may see what: ask `AccessService` first. Every method names one person, and
 * nothing of another one is ever read or changed. References are unique only within a person. Each
 * method reads one state of the database, and saves all of its change or nothing. Everything here goes
 * when the person is deleted. Errors never repeat a stored value.
 */
export interface RequestRepository {
  /**
   * What a list shows of all requests of a person, without history and the texts of letters. A damaged request does
   * not keep the others from being read.
   */
  list(personId: PersonId): Promise<RequestList>;
  /** Fails with an `UnreadableRequestError` when the request itself is damaged. */
  find(personId: PersonId, ref: RequestRef): Promise<RequestWithLetters | undefined>;
  /**
   * Every letter that waits, in the order in which they go. Fails with an `UnreadableRequestError` when
   * one is damaged, because nobody can approve a list that lacks one.
   */
  listWaiting(personId: PersonId): Promise<readonly WaitingLetter[]>;
  /** For `RequestReadModel`. Undefined when there is no such person. */
  load(personId: PersonId): Promise<StoredRequests | undefined>;
  /**
   * Saves the changes to what has the version `basedOn`. False, with nothing changed, when it has
   * another one by now or there is no such person.
   *
   * Throws an `EventError` for news that could hold something personal. Then nothing was changed.
   */
  save(personId: PersonId, basedOn: string, changes: RequestChanges): Promise<boolean>;
  /**
   * Keeps which requests upstream has no checked way for, in place of those that were saved before. Nothing else
   * changes, and no version does. False when there is no such person.
   */
  saveNotCovered(personId: PersonId, refs: readonly RequestRef[]): Promise<boolean>;
  /**
   * Puts `now` in the place of `was`. False, with nothing changed, when another mark is there by now or
   * there is no such person. Only `RecordCheck` calls this, and nothing else changes a mark.
   *
   * With an entry for the audit trail, that is one step with the change: there is never one without the
   * other. One that `checkAuditEntry` refuses undoes the change as well.
   */
  replaceMark(
    personId: PersonId,
    was: StoredMark,
    now: RecordMark,
    audited?: { readonly entry: NewAuditEntry; readonly at: Date },
  ): Promise<boolean>;
  /**
   * Keeps letters that have just gone, in this order, with what only the app knows of them: the
   * address and the time. False when there is no such person.
   *
   * What a send sent is kept by `SendingRepository.end`, in one step with the rest.
   *
   * Call it before the rebuild after the job. The rebuild then sees that a first letter is there. In the
   * other order the letter is there twice, once without the address and the time.
   */
  addSent(personId: PersonId, letters: readonly KeptLetter[]): Promise<boolean>;
  /**
   * Whether a letter is kept with its address and without a time. That is one of which nobody knew whether it
   * went, and `countedAsSent` tells more.
   */
  isAnyWithoutTime(personId: PersonId): Promise<boolean>;
  /**
   * The people whose last job left another record than the one that their list was read from. Nobody whose
   * job is at work or was cut off is among them, and nobody whose mark is damaged.
   */
  listBehind(): Promise<readonly PersonId[]>;
  /**
   * Keeps news that no change of the requests brings. False when there is no such person. Throws an
   * `EventError` as `save` does.
   */
  addNews(personId: PersonId, news: News): Promise<boolean>;
  /** Everything that nobody was told yet, oldest first: of one person, or of everybody. */
  listNews(personId?: PersonId): Promise<readonly UntoldNews[]>;
  /** The person was told. What is gone already does no harm. */
  removeNews(ids: readonly number[]): Promise<void>;
  /**
   * The complaints that somebody has put away, by their request, each with what `putAway` was told that it is
   * about. Whoever asks compares that with how it is now. What is damaged is left out, so it shows again.
   */
  listPutAway(personId: PersonId): Promise<ReadonlyMap<RequestRef, string>>;
  /**
   * In place of what was put away for this request before. It is kept whatever becomes of the request, and
   * changes no version. False when there is no such person.
   */
  putAway(personId: PersonId, ref: RequestRef, about: string): Promise<boolean>;
  /** What is not put away does no harm. */
  bringBack(personId: PersonId, ref: RequestRef): Promise<void>;
  /**
   * The reminders that must not go, whatever upstream writes. `SendingRepository.approve` and `act` save those
   * that somebody sets aside, in the same step as that decision. Ask `KeptBackReminders`, which also logs
   * what is damaged.
   */
  listKeptBack(personId: PersonId): Promise<KeptBack>;
  /**
   * The person undoes that they set it aside (`left-out`, or `unclear` in its place). Any other reason for this
   * request stays, and so does everything about the other requests. `audited` is saved with it. False, with
   * nothing saved, when it was not set aside or there is no such person.
   *
   * When something was damaged, nobody can tell which other ones were set aside. So those of `others`, which
   * are all other requests of the person, are kept back as `unclear` in its place, and can be undone one by
   * one.
   */
  letReminderGo(
    personId: PersonId,
    ref: RequestRef,
    others: readonly RequestRef[],
    audited: { readonly entry: NewAuditEntry; readonly at: Date },
  ): Promise<boolean>;
}
