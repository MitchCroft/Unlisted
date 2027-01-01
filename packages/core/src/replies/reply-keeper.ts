import { describeError } from '../errors/describe-error.js';
import { problemCodeOf } from '../problems/problems.js';
import type { PersonId, RequestRef } from '../ids.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import {
  KEPT_FOR_PLACE,
  UnreadableReplyError,
  type FetchedTexts,
  type LineOfReply,
  type NewReply,
  type ReadInLook,
  type ReplyRepository,
  type ReplyWithoutText,
} from '../ports/reply-repository.js';
import type { ProblemCode } from '../problems/problems.js';
import { asReplyId, type ReplyContent, type ReplyId } from './reply.js';
import { FIRST_LETTERS } from './retention.js';

export interface ReplyKeeperParts {
  readonly repository: ReplyRepository;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

/** A mail as it was found in the mailbox. Nothing in it can be relied on. */
export interface ReadMail {
  /** Its name in upstream's record (`UpstreamRecord.mailRead`). Undefined for a text that was pasted. */
  readonly mailId: string | undefined;
  /** Undefined for a mail that answers no request. Nothing of it is stored. */
  readonly reply: ReadReply | undefined;
}

export interface ReadReply {
  readonly ref: RequestRef;
  /** `BrokerReply.kind` */
  readonly kind: string;
  /** Undefined when there is none. A date that cannot be right counts as none. */
  readonly receivedAt: Date | undefined;
  /** When the first letter of the request went, if that is known. No answer is older. */
  readonly letterSentAt: Date | undefined;
  /** As in `NewReply`. */
  readonly content: NewReply['content'];
  readonly line?: LineOfReply;
  /** As in `NewReply`. */
  readonly origin?: NewReply['origin'];
}

/** The text of a reply that is stored without one. */
export interface FetchedText {
  readonly id: ReplyId;
  readonly receivedAt: Date | undefined;
  readonly letterSentAt: Date | undefined;
  readonly content: ReplyContent;
  /** As in `FetchedTexts`. */
  readonly forOwnerOnly?: boolean;
}

/** As much as upstream reads of a reply. */
const MOST_TEXT = 100_000;
/** No honest mail has a longer sender or subject. */
const MOST_LINE = 1_000;
/** The clocks of two mail servers can differ, and so can their time zones. */
const CLOCKS_DIFFER_MS = 24 * 60 * 60 * 1000;

/**
 * Stores what a look into a mailbox found, and deletes what is too old. It is for jobs, which have asked
 * whether they may work for the person. `Replies` is for what somebody asks for.
 *
 * Methods throw the errors of the database, which are for the caller to log and hold nothing of a reply.
 */
export class ReplyKeeper {
  private isRemovingBroken = false;
  /** Of whom the log says that nobody can tell how long their texts are kept. */
  private damaged: ReadonlySet<PersonId> = new Set();

  constructor(private readonly parts: ReplyKeeperParts) {}

  /** Whether the app is to read the text of new replies. If not, nothing may fetch one. */
  async readsTexts(personId: PersonId): Promise<boolean> {
    return (await this.parts.repository.replyTexts(personId)) === 'read-by-the-app';
  }

  /** Those of these mails that no look is done with yet, also when it was cut off. */
  notLookedAt(personId: PersonId, mailIds: readonly string[]): Promise<readonly string[]> {
    return this.parts.repository.notLookedAt(personId, mailIds);
  }

  /** As `ReplyRepository.listWithoutText`. */
  listWithoutText(personId: PersonId): Promise<readonly ReplyWithoutText[]> {
    return this.parts.repository.listWithoutText(personId);
  }

  /** As `ReplyRepository.addTexts`, with texts as they were found. */
  addTexts(
    personId: PersonId,
    { texts, ...mails }: Omit<FetchedTexts, 'texts'> & { readonly texts: readonly FetchedText[] },
  ): Promise<boolean> {
    const now = this.parts.clock.now();
    return this.parts.repository.addTexts(personId, {
      ...mails,
      texts: texts.map(({ id, receivedAt, letterSentAt, content, forOwnerOnly = false }) => ({
        ...{ id, forOwnerOnly },
        receivedAt: rightTime(receivedAt, letterSentAt, now),
        storedAt: now,
        content: toStorable(content),
      })),
    });
  }

  /**
   * Stores the replies among these mails, and remembers all of the mails. Then it deletes what is too old.
   * Answers with the replies that are new, each of them only once, however often its mail is brought. The
   * answer is undefined when the person is not there any more.
   *
   * Bring all mails with the same id at once: they can be different ones, and after this look the app
   * takes every mail with that id for one that it knows.
   *
   * `read` is as in `ReplyRepository.add`.
   */
  async save(
    personId: PersonId,
    mails: readonly ReadMail[],
    read?: ReadInLook,
  ): Promise<readonly ReplyId[] | undefined> {
    const { repository, clock, ids } = this.parts;
    const now = clock.now();
    const added = await repository.add(
      personId,
      mails.map(({ mailId, reply }) => ({
        // Two mails without an id are not the same one. Showing one twice is better than losing one.
        mailId: mailId === '' ? undefined : mailId,
        reply: reply === undefined ? undefined : toNew(reply, asReplyId(ids.newId()), now),
      })),
      read,
    );
    await this.removeOld();
    return added;
  }

  /**
   * Deletes the content that is older than each person wants to keep it. Call it at every start as well: somebody whose
   * mailbox nobody looks into any more has old replies too. It never fails. What it could not do is in
   * the log, and the next look tries again.
   */
  async removeOld(): Promise<void> {
    const { repository, clock, logger } = this.parts;
    try {
      const { replies, damaged } = await repository.removeOld(clock.now());
      this.isRemovingBroken = false;
      this.reportDamaged(damaged);
      if (replies > 0) {
        logger.info('Deleted the text of replies that were too old', { replies });
      }
    } catch (error) {
      if (this.isRemovingBroken) return;
      this.isRemovingBroken = true;
      logger.error(
        'The text of old replies could not be deleted. The app tries again each time it looks for ' +
          'replies, once a day, and at each start',
        { problemCode: problemCodeOf(error), ...describeError(error) },
      );
    }
  }

  /** Once for each person, and again only after it could be read. */
  private reportDamaged(people: readonly PersonId[]): void {
    for (const personId of people) {
      if (this.damaged.has(personId)) continue;
      this.parts.logger.error(
        'Nobody can tell for how long the texts of the replies to a person are kept. None of them is ' +
          'deleted until somebody chooses again. Nobody else is affected',
        {
          ...{ personId, problemCode: TIME_DAMAGED },
          ...describeError(new UnreadableReplyError(personId, KEPT_FOR_PLACE)),
        },
      );
    }
    this.damaged = new Set(people);
  }
}

/** The choice how long the texts are kept is damaged. Choosing again repairs it. */
export const TIME_DAMAGED: ProblemCode = 'JOB-11';

const toNew = (
  { ref, kind, receivedAt, letterSentAt, content, line, origin }: ReadReply,
  id: ReplyId,
  now: Date,
): NewReply => ({
  id,
  ref,
  receivedAt: rightTime(receivedAt, letterSentAt, now),
  storedAt: now,
  kind: storable(kind, MOST_LINE),
  content: typeof content === 'object' ? toStorable(content) : content,
  ...(line === undefined ? {} : { line }),
  ...(origin === undefined ? {} : { origin }),
});

/**
 * The date of a mail, or the time of the look when that date cannot be right. The sender can write any
 * date, and a wrong one would put the reply in the wrong place of the history.
 */
function rightTime(given: Date | undefined, letterSentAt: Date | undefined, now: Date): Date {
  const earliest = Math.max(
    FIRST_LETTERS.getTime(),
    (letterSentAt?.getTime() ?? 0) - CLOCKS_DIFFER_MS,
  );
  // False as well for a date that is none.
  const isRight = given !== undefined && given.getTime() >= earliest && given <= now;
  return isRight ? given : now;
}

export const toStorable = ({
  sender,
  subject,
  text,
  isCut,
  hasAttachments,
}: ReplyContent): ReplyContent => ({
  sender: storable(sender, MOST_LINE),
  subject: storable(subject, MOST_LINE),
  text: storable(text, MOST_TEXT),
  isCut: isCut || text.length > MOST_TEXT,
  hasAttachments,
});

/**
 * At most so much of a text, with a mark in place of what a database cannot hold: Postgres refuses the
 * character 0, and neither database can write half of a character that JavaScript has in two.
 */
function storable(text: string, most: number): string {
  const start = text.length > most ? text.slice(0, most).replace(/[\ud800-\udbff]$/, '') : text;
  return start.replaceAll('\0', '\ufffd').replace(/\p{Surrogate}/gu, '\ufffd');
}
