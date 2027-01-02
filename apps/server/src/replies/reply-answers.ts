import {
  OneAtATime,
  connectedSettings,
  type AccessService,
  type Accounts,
  type Actor,
  type AnswerOf,
  type CredentialStore,
  type Job,
  type JobRepository,
  type LastLook,
  type MeaningAnswer,
  type MeaningWord,
  type MailboxLookRepository,
  type People,
  type PasteTextResult,
  type PersonId,
  type Refused,
  type Replies,
  type ReplyId,
  type RequestRepository,
  type ROUTES,
  type RunAnswer,
  type ShownReply,
  type ShownSummary,
  type TextHash,
  type UnclearMail,
  type Unreadable,
  waitsToBeRead,
} from '@unlisted/core';
import { whoSaid, type WhoSaid } from '../audit/shown-accounts.js';
import { isOpen, runAnswer } from '../requests/run-answer.js';
import { replyLine, saidAnswer } from '../requests/timeline.js';
import type { JobStarts } from '../worker/job-starts.js';
import type { ReplyMeanings, SayMeaningResult } from './reply-meanings.js';

export interface ReplyAnswersParts {
  readonly replies: Pick<Replies, 'list' | 'find' | 'markRead' | 'pasteText' | 'replyTexts'>;
  readonly access: Pick<AccessService, 'authorise'>;
  readonly accounts: Pick<Accounts, 'find'>;
  readonly meanings: Pick<ReplyMeanings, 'canSay' | 'say'>;
  readonly people: Pick<People, 'find'>;
  readonly requests: Pick<RequestRepository, 'list'>;
  readonly jobs: Pick<JobRepository, 'listNewest'>;
  readonly looks: Pick<MailboxLookRepository, 'find'>;
  readonly unclearMail: Pick<UnclearMail, 'of'>;
  readonly mailboxes: Pick<CredentialStore, 'listMailConnections'>;
  readonly jobStarts: Pick<JobStarts, 'add'>;
  readonly hash: TextHash;
}

type Answer<Value, No = never> = { readonly ok: true; readonly answer: Value } | Refused | No;
interface NoSuchReply {
  readonly ok: false;
  readonly reason: 'no-such-reply';
}
export type LookResult = Answer<
  RunAnswer,
  | Unreadable
  | { readonly ok: false; readonly reason: 'set-up-not-finished' | 'mailbox-not-ready' }
  | { readonly ok: false; readonly reason: 'too-often'; readonly seconds: number }
>;

const MOST_RUNS = 100;
const NOT_SET_UP = { ok: false, reason: 'set-up-not-finished' } as const;
const NOT_READY = { ok: false, reason: 'mailbox-not-ready' } as const;

/**
 * What the pages get to know about the replies of companies, and "Check now". What a reply says comes only
 * from `Replies`, which asks who may see it. Here it only gets the name of the company.
 */
export class ReplyAnswers {
  /** So that a double press starts one job. */
  private readonly turns = new OneAtATime<PersonId>();

  constructor(private readonly parts: ReplyAnswersParts) {}

  async list(
    actor: Actor,
    personId: PersonId,
    show?: 'to-read',
  ): Promise<Answer<AnswerOf<typeof ROUTES.replies>>> {
    const { jobs, looks, replies, unclearMail } = this.parts;
    const found = await replies.list(actor, personId);
    if (!found.ok) return found;
    const [choice, look, runs, lineOf] = [
      await replies.replyTexts(actor, personId),
      await looks.find(personId),
      await jobs.listNewest(personId, MOST_RUNS),
      await this.linesOf(
        personId,
        await whoSaid(this.parts.accounts, actor, found.isOwner, found.replies),
      ),
    ];
    const newest = runs.find(({ kind }) => kind === 'read_replies');
    const wanted =
      show === undefined ? found.replies : found.replies.filter((reply) => waitsToBeRead(reply));
    return {
      ok: true,
      answer: {
        replies: [...wanted].reverse().map(lineOf),
        damagedReplies: found.damaged.length,
        look: newest && runAnswer(newest, undefined, whatCame(newest, look)),
        unclearMail: {
          count: look?.unclearMail ?? 0,
          subjects: found.isOwner && look ? unclearMail.of(personId, look.jobId) : undefined,
        },
        choiceIsDamaged: !choice.ok && choice.reason === 'unreadable',
      },
    };
  }

  async find(
    actor: Actor,
    personId: PersonId,
    id: ReplyId,
  ): Promise<Answer<AnswerOf<typeof ROUTES.reply>, NoSuchReply | Unreadable>> {
    const found = await this.parts.replies.find(actor, personId, id);
    return found.ok ? this.answerOf(actor, personId, found.reply) : found;
  }

  /**
   * What was pasted comes back as it is stored. `insteadOf` is the mark of the words that the page showed. If
   * others are there, no text goes along, and the repository sees in one step whether that is still right.
   */
  async pasteText(
    actor: Actor,
    personId: PersonId,
    id: ReplyId,
    text: string,
    insteadOf?: string,
  ): Promise<
    Answer<AnswerOf<typeof ROUTES.reply>> | Exclude<PasteTextResult, { readonly ok: true }>
  > {
    const { replies } = this.parts;
    const found = insteadOf === undefined ? undefined : await replies.find(actor, personId, id);
    const now = found?.ok === true ? found.reply.content : undefined;
    const before =
      typeof now === 'object' && this.markOf(now.text) === insteadOf ? now.text : undefined;
    const pasted = await replies.pasteText(actor, personId, id, text, before);
    return pasted.ok ? this.answerOf(actor, personId, pasted.reply) : pasted;
  }

  private markOf(text: string): string {
    return this.parts.hash.sha256(text);
  }

  /** Somebody says what it means. `seen` is the mark that the page got with it. */
  async say(
    actor: Actor,
    personId: PersonId,
    id: ReplyId,
    meaning: MeaningWord,
    seen: string,
  ): Promise<Answer<MeaningAnswer> | Exclude<SayMeaningResult, { readonly ok: true }>> {
    const result = await this.parts.meanings.say(actor, personId, id, meaning, seen);
    if (!result.ok) return result;
    const { noAnswerBecause, reply, run } = result;
    const { said } = reply;
    // Somebody has changed it at this moment.
    if (typeof said !== 'object') return { ok: false, reason: 'changed-since' };
    return {
      ok: true,
      answer: {
        said: saidAnswer(said, await this.whoSaidOf(actor, personId, reply)),
        ...(run === undefined ? {} : { run }),
        ...(noAnswerBecause === undefined ? {} : { noAnswerBecause }),
      },
    };
  }

  private async whoSaidOf(
    actor: Actor,
    personId: PersonId,
    reply: Pick<ShownReply, 'said'>,
  ): Promise<WhoSaid> {
    const { access, accounts } = this.parts;
    const decision = await access.authorise(actor, personId, 'view');
    const isOwner = decision.allowed && decision.via === 'owner';
    return whoSaid(accounts, actor, isOwner, [reply]);
  }

  private async answerOf(
    actor: Actor,
    personId: PersonId,
    reply: ShownReply,
  ): Promise<{ readonly ok: true; readonly answer: AnswerOf<typeof ROUTES.reply> }> {
    const { content, ...about } = reply;
    const lineOf = await this.linesOf(personId, await this.whoSaidOf(actor, personId, reply));
    const canSayMeaning = await this.parts.meanings.canSay(actor, personId, reply);
    const isThere = typeof content !== 'string';
    return {
      ok: true,
      answer: {
        ...lineOf({ ...about, content: isThere ? 'kept' : content }),
        content: isThere ? content : undefined,
        ...(isThere && about.forOwnerOnly && about.origin === 'mailbox'
          ? { namedOnlyInText: true }
          : {}),
        ...(isThere && about.origin === 'pasted' ? { textMark: this.markOf(content.text) } : {}),
        // Only the job that read the reply knew it (#386).
        answerToSendByHand: undefined,
        ...(canSayMeaning === undefined ? {} : { canSayMeaning }),
      },
    };
  }

  markRead(actor: Actor, personId: PersonId, id: ReplyId): ReturnType<Replies['markRead']> {
    return this.parts.replies.markRead(actor, personId, id);
  }

  /** "Check now". One that waits or is on is given back, so that nobody is signed in twice for it. */
  async look(actor: Actor, personId: PersonId): Promise<LookResult> {
    // First, so that nobody else can hold up those who may.
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    const found = await this.parts.people.find(actor, personId);
    if (!found.ok) {
      return { ok: false, reason: found.reason === 'unreadable' ? 'unreadable' : 'no_such_person' };
    }
    if (!found.person.isSetUp) return NOT_SET_UP;
    return this.turns.run(personId, () => this.lookAlone(actor, personId));
  }

  private async lookAlone(actor: Actor, personId: PersonId): Promise<LookResult> {
    const { jobs, jobStarts, mailboxes } = this.parts;
    const openOne = async (): Promise<RunAnswer | undefined> => {
      const runs = await jobs.listNewest(personId, MOST_RUNS);
      const job = runs.find((each) => each.kind === 'read_replies' && isOpen(each));
      return job && runAnswer(job);
    };
    const already = await openOne();
    if (already !== undefined) return { ok: true, answer: already };
    const [mailbox] = await mailboxes.listMailConnections(personId);
    if (mailbox === undefined || connectedSettings(mailbox) === undefined) return NOT_READY;
    const started = await jobStarts.add(actor, personId, 'read_replies');
    if (!started.queued) {
      return started.reason === 'too-often'
        ? { ok: false, reason: 'too-often', seconds: started.seconds }
        : { ok: false, reason: started.reason };
    }
    const runs = await jobs.listNewest(personId, MOST_RUNS);
    const job = runs.find(({ id }) => id === started.jobId);
    if (job === undefined) throw new Error('The look that was just asked for is not there');
    return { ok: true, answer: runAnswer(job) };
  }

  private async linesOf(personId: PersonId, who: WhoSaid) {
    const { requests } = await this.parts.requests.list(personId);
    const names = new Map(requests.map(({ ref, brokerName }) => [ref, brokerName]));
    return (reply: ShownSummary) => replyLine(reply, names.get(reply.ref) ?? reply.ref, who);
  }
}

/** Undefined when the last look that is stored is another one. */
function whatCame({ id }: Job, look: LastLook | undefined): string | undefined {
  if (look?.jobId !== id) return undefined;
  const { newReplies } = look;
  if (newReplies === 0) return 'There is no new reply.';
  return newReplies === 1
    ? 'There is 1 new reply.'
    : `There are ${String(newReplies)} new replies.`;
}
