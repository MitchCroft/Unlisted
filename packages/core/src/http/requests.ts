import type { JobKind, JobState } from '../jobs/job.js';
import type { FormProblem, WaitingForm } from '../ports/upstream.js';
import type { ProblemCode } from '../problems/problems.js';
import type { RecordProblem } from '../record-check/index.js';
import type { KeptBackReason } from '../requests/kept-back.js';
import type { OldDetails } from '../requests/old-details.js';
import type { RequestSummary } from '../requests/request.js';
import type { Bucket, StatusView } from '../status/status-mapping.js';
import type { NamedLetter, SentLetterAnswer, WaitingLetterAnswer } from './letters.js';
import type { ReplyLine, SaidOfRequest } from './replies.js';
import { route, type IsoTime } from './route.js';
import { object, oneOf, optional, text, yesOrNo } from './shape.js';

/** What a request asks somebody to do, so that a press leads right there. */
export type WhatToDo =
  | 'check-letter'
  | 'send-by-hand'
  | 'fill-in-form'
  | 'identity'
  | 'details'
  /** The app cannot tell what they mean. */
  | 'read-reply'
  /** A reply is there, and what is stored of it is damaged. */
  | 'reply-damaged'
  /** The company asked for something, and no answer went, or nobody can tell whether one did. */
  | 'answer-missing'
  | 'complain'
  | 'look';

export interface RequestLine {
  readonly ref: string;
  readonly company: string;
  readonly status: StatusView;
  /** Undefined when nobody has to do anything. */
  readonly toDo: WhatToDo | undefined;
  /**
   * Somebody can complain, and has put that away. So it is not in `toDo`, until there is something new to
   * complain about. The status stays what it is.
   */
  readonly complaintPutAway?: true;
  readonly via: RequestSummary['via'];
  readonly sentAt: IsoTime | undefined;
  /** When the newest reply came. */
  readonly answeredAt: IsoTime | undefined;
  /** When the reminder went. */
  readonly remindedAt: IsoTime | undefined;
  /** What comes next, and when. `complain` is for the person: the time after the reminder is over then. */
  readonly next:
    { readonly what: 'reminder' | 'final-notice' | 'complain'; readonly at: IsoTime } | undefined;
  /**
   * A letter or a form waits that was written before the person's details changed (`WaitingLetterAnswer` and
   * `FormAnswer` have the same). When `isCertain` is false, nobody can tell.
   */
  readonly oldDetails?: Pick<OldDetails, 'isCertain' | 'isBehind'>;
  /**
   * The person moved, and the removal tool does not write to this company for where they live now. So it took
   * this letter out, and it did not go. Name it: nothing else says why.
   */
  readonly setAsideByMove?: SetAsideByMove;
  /**
   * What somebody here said that the newest answer means, while that counts. With `deleted`, `nothing` and
   * `refused` the status comes from it, and not from the company.
   */
  readonly said?: SaidOfRequest;
  /** The letter of `sentAt` only counts as sent, as in `SentLetterAnswer`. Never say that it went. */
  readonly countedAsSent?: true;
  /** The same of the reminder of `remindedAt`. */
  readonly reminderCountedAsSent?: true;
}

/** A follow-up that the removal tool set aside by itself. */
export interface SetAsideByMove {
  readonly kind: 'answer' | 'reminder' | 'final-notice';
  /** When the details changed. */
  readonly at: IsoTime;
}

export type RunNeeds =
  /** A pasted reply can belong to several requests, or names others than the one it was pasted beside. */
  | { readonly reason: 'which-request'; readonly refs: readonly string[] }
  /** The letter of the request still waits. If the person sent it, they say so first. */
  | { readonly reason: 'still-waits' }
  /** These still wait: they say something else than when they were shown. Show them again. */
  | { readonly reason: 'letters-stayed'; readonly letters: readonly NamedLetter[] }
  /**
   * Nothing went, or not any more, because the agreement was taken back or given again. Say "Waiting for your
   * OK", and not that something failed.
   */
  | { readonly reason: 'your-ok' };

/**
 * Something that the app did, or is doing. The removal tool takes its time, so what makes it work answers
 * with this at once, and the page asks for `runs` until it has ended.
 */
export interface RunAnswer {
  readonly id: string;
  readonly kind: JobKind;
  readonly state: JobState;
  /** When it ended, or began, or was asked for: the last of them that has happened. */
  readonly at: IsoTime;
  /**
   * In a sentence, without anything of the company or of the mail. Undefined until it has ended. When it
   * failed, `whyJobFailed` has it.
   */
  readonly outcome: string | undefined;
  readonly problemCode: ProblemCode | undefined;
  /** Why it changed nothing, or not all of it, and what the person has to say first. */
  readonly needs: RunNeeds | undefined;
  /**
   * How many letters it has written so far. Only while it writes, and left out until the first ones are
   * there. The removal tool does not say how many come, so there is no total.
   */
  readonly lettersWritten?: number | undefined;
}

/** Why nothing goes on for a person, the first thing to repair first. */
export type Stuck =
  | 'no-details'
  | 'no-consent'
  /** No letters can be written yet for where they live. */
  | 'no-letters-here'
  /** Not for somebody who sends every letter by hand (`Overview.sendsByHand`). */
  | 'no-mailbox'
  | 'mailbox-refused'
  | 'reconnect-mailbox'
  /** It was not tested as it is saved now, or its test failed for another reason than the password. */
  | 'mailbox-not-ready'
  /** Somebody has to say what became of letters. */
  | 'open-question'
  /** Mail in the mailbox stops the look for replies. See RECORD-01. */
  | 'mailbox-stops-reading'
  | 'on-hold';

/** The work for a person stopped, because their folder is not the one that the last work left. */
export interface Hold {
  readonly why: RecordProblem;
  /** Undefined when nobody knows. */
  readonly since: IsoTime | undefined;
  /** False: the person has to tell an admin. */
  readonly adminsWereTold: boolean;
}

export interface Overview {
  /** When the app last read what is below. Undefined before the first time. */
  readonly readAt: IsoTime | undefined;
  readonly counts: Readonly<Record<Bucket, number>>;
  /**
   * So many of `they_say_resolved` and of `needs_escalation` are there because of what somebody here said that an
   * answer means, and not because of the word of the company. Keep the two apart wherever there is a number.
   */
  readonly saidHere: Readonly<Record<'they_say_resolved' | 'needs_escalation', number>>;
  /**
   * Of those that wait for the company, how many have a letter that only counts as sent (`countedAsSent`). Never
   * say of them that they have it. Left out when there is none.
   */
  readonly waitingForCounted?: number;
  /** Requests in a state that this version does not know. */
  readonly unknown: number;
  /** The most urgent first. */
  readonly toDo: readonly RequestLine[];
  /** What comes next by itself, the soonest first. */
  readonly next: readonly RequestLine[];
  readonly running: RunAnswer | undefined;
  readonly stuck: Stuck | undefined;
  /** With `on-hold`. */
  readonly hold: Hold | undefined;
  /** Requests and letters that are stored and cannot be read. They are in none of the numbers. */
  readonly damaged: number;
  /** Replies that are stored and cannot be read. Their requests are in the numbers. */
  readonly damagedReplies: number;
  /**
   * Something went to a company, by letter or by form, and a mailbox is connected. Before that, no look can
   * find a reply, so do not say that there was none lately.
   */
  readonly canFindReplies: boolean;
  /**
   * There is no mailbox, and the owner chose to send every letter by hand. So nothing is missing. Say what does
   * not happen without one, and how to change it, and not that something is wrong.
   */
  readonly sendsByHand: boolean;
  /**
   * The record of these requests gets so large that the app will not read it some day (RECORD-03). Nothing
   * has stopped because of it yet. Only whoever runs the app can do something about it.
   */
  readonly isHistoryLarge: boolean;
}

export interface RequestsAnswer {
  readonly requests: readonly RequestLine[];
  /** Without the filters. */
  readonly total: number;
  readonly damaged: number;
  readonly damagedReplies: number;
  readonly readAt: IsoTime | undefined;
}

/** One list, the oldest first. A reply that is in the history and in the mailbox is there once. */
export type TimelineEntry =
  /** A line of the removal tool, as it wrote it. Show it as plain text. */
  | { readonly kind: 'note'; readonly at: IsoTime | undefined; readonly text: string }
  /** The person set the reminder aside, so none goes. Once, however often the removal tool writes it. */
  | { readonly kind: 'reminder-left-out'; readonly at: IsoTime | undefined }
  | { readonly kind: 'letter'; readonly at: IsoTime | undefined; readonly letter: SentLetterAnswer }
  /** The person submitted it. The text is what they were given to paste, if it is kept. */
  | { readonly kind: 'form'; readonly at: IsoTime | undefined; readonly text: string | undefined }
  | { readonly kind: 'reply'; readonly at: IsoTime; readonly reply: ReplyLine }
  /** The same as `RequestAnswer.notSent`. */
  | { readonly kind: 'letter-not-sent'; readonly at: IsoTime; readonly to: string | undefined };

export interface RequestAnswer extends RequestLine {
  readonly timeline: readonly TimelineEntry[];
  readonly waiting: readonly WaitingLetterAnswer[];
  /**
   * A letter was to go again, to another address of the company, and did not: the company wrote again first, and
   * the removal tool then counts the letter as sent. It does not wait any more, and it is not among the letters
   * that went. Say so, and offer it to copy. Without `letter`, its text is not there any more.
   */
  readonly notSent?: {
    readonly at: IsoTime;
    readonly letter?: Pick<WaitingLetterAnswer, 'to' | 'subject' | 'text'>;
  };
  /** Letters that are there and cannot be read. */
  readonly damagedLetters: number;
  readonly damagedReplies: number;
  /**
   * The ids of those damaged replies that nobody has marked as read, for `markReplyRead`. One whose id is
   * damaged too is only in the number.
   */
  readonly damagedToRead: readonly string[];
  /**
   * Why no reminder goes to this company, while one would be due some day. The owner can undo it
   * (`letReminderGo`), but not `said`: that ends when somebody says something else about the answer.
   */
  readonly reminderKeptBack?: KeptBackReason;
  readonly form: FormAnswer | undefined;
  /**
   * The person said that the form does not work or asks for too much, so it waits no more. The fingerprint is
   * for "I want to try it again" (`reportForm` with `try-again`).
   */
  readonly formOnHold?: string | undefined;
  /** Only for the part that is closed until somebody opens it. */
  readonly expert: {
    readonly state: string;
    readonly law: string | undefined;
    /** Left out for a helper when it can be from a mail whose text only the owner gets. */
    readonly theirRef: string | undefined;
    readonly bouncedTo: string | undefined;
  };
}

/** A form that the person fills in. Everything in it is plain text, the address of the page too. */
export interface FormAnswer extends Pick<WaitingForm, 'page' | 'asksFor' | 'instructions'> {
  /** Of exactly this form. Send it back to say which one was on the screen. */
  readonly fingerprint: string;
  readonly enter: readonly { readonly label: string; readonly value: string }[];
  /** The text to paste. */
  readonly text: string | undefined;
  /** As in `WaitingLetterAnswer`, about `text`. What is in `enter` has the details of now, except with `isBehind`. */
  readonly oldDetails?: OldDetails;
  /** False when "it demands an identity document" was said already: a second time ends the request. */
  readonly canDemandId: boolean;
  /** What the company was written about this form already. The removal tool takes each only once. */
  readonly toldThem: readonly Extract<FormProblem, 'broken' | 'asks-for-more'>[];
}

export const requestRoutes = {
  overview: route<Overview>()({
    method: 'GET',
    url: '/api/people/:personId/overview',
    access: { person: 'view' },
  }),
  /** All that fit, without pages: one person has some hundreds. */
  requests: route<RequestsAnswer>()({
    method: 'GET',
    url: '/api/people/:personId/requests',
    access: { person: 'view' },
    query: object({
      bucket: optional(
        oneOf(
          'needs_you',
          'waiting_on_broker',
          'they_say_resolved',
          'needs_escalation',
          'closed',
          'unknown',
        ),
      ),
      search: optional(text(200, 0)),
      sort: optional(oneOf('urgent', 'company', 'newest', 'oldest')),
    }),
  }),
  request: route<RequestAnswer>()({
    method: 'GET',
    url: '/api/people/:personId/requests/:ref',
    access: { person: 'view' },
  }),
  /**
   * For a request with `complain` to do: put it away, or bring it back. Refused with `changed-since` when there
   * is nothing to complain about any more.
   */
  putComplaintAway: route<undefined>()({
    method: 'PUT',
    url: '/api/people/:personId/requests/:ref/complaint',
    access: { person: 'manage' },
    body: object({ isPutAway: yesOrNo }),
  }),
  /**
   * The owner undoes that the reminder was set aside. The next time the app looks for what is due, it is
   * written again, and it waits for a look like any other. Nothing changes when it was not set aside.
   *
   * With `stillKeptBack`, none comes all the same: somebody said that an answer means that it is over or that they
   * refuse. Do not say then that the company can get a reminder again.
   */
  letReminderGo: route<{ readonly stillKeptBack?: KeptBackReason }>()({
    method: 'DELETE',
    url: '/api/people/:personId/requests/:ref/reminder-left-out',
    access: { person: 'manage' },
  }),
  /** The newest 100, the newest first. */
  runs: route<{ readonly runs: readonly RunAnswer[] }>()({
    method: 'GET',
    url: '/api/people/:personId/runs',
    access: { person: 'view' },
  }),
} as const;
