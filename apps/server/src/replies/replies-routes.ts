import {
  ROUTES,
  asJobId,
  asReplyId,
  type ChooseKeptForResult,
  type ChooseTextsResult,
  type KeptFor,
  type LookedMyselfResult,
  type MailboxLooks,
  type PasteTextResult,
  type Replies,
  type ReplyResult,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { askToWait } from '../http/ask-to-wait.js';
import { addRoute, refuse, withStatus } from '../http/shared-route.js';
import type { LookResult, ReplyAnswers } from './reply-answers.js';
import type { SayMeaningResult } from './reply-meanings.js';

export interface RepliesRoutesDependencies {
  readonly replies: Pick<Replies, 'chooseKeptFor' | 'chooseReplyTexts'>;
  readonly replyAnswers: ReplyAnswers;
  readonly looks: Pick<MailboxLooks, 'lookedMyself'>;
}

/** The replies of companies, and what a person decides about them. The services ask who may do it. */
export function installRepliesRoutes(
  app: FastifyInstance,
  { looks, replies, replyAnswers }: RepliesRoutesDependencies,
): void {
  addRoute(app, ROUTES.replies, async ({ actor, personId, query, reply }) => {
    const result = await replyAnswers.list(actor, personId, query.show);
    return result.ok ? result.answer : no(reply, result);
  });

  addRoute(app, ROUTES.reply, async ({ actor, personId, params, reply }) => {
    const result = await replyAnswers.find(actor, personId, asReplyId(params.replyId ?? ''));
    return result.ok ? result.answer : no(reply, result);
  });

  addRoute(app, ROUTES.markReplyRead, async ({ actor, personId, params, reply }) => {
    const result = await replyAnswers.markRead(actor, personId, asReplyId(params.replyId ?? ''));
    return result.ok ? reply.code(204).send() : no(reply, result);
  });

  addRoute(app, ROUTES.lookForReplies, async ({ actor, personId, reply }) => {
    const result = await replyAnswers.look(actor, personId);
    if (result.ok) return reply.code(202).send(result.answer);
    return result.reason === 'too-often' ? askToWait(reply, result.seconds) : no(reply, result);
  });

  addRoute(app, ROUTES.pasteReplyText, async ({ actor, personId, params, body, reply }) => {
    const id = asReplyId(params.replyId ?? '');
    const { text, insteadOf } = body;
    const result = await replyAnswers.pasteText(actor, personId, id, text, insteadOf);
    return result.ok ? result.answer : no(reply, result);
  });

  addRoute(app, ROUTES.sayWhatReplyMeans, async ({ actor, personId, params, body, reply }) => {
    const id = asReplyId(params.replyId ?? '');
    const result = await replyAnswers.say(actor, personId, id, body.meaning, body.seen);
    if (result.ok) return result.answer;
    return result.reason === 'too-often' ? askToWait(reply, result.seconds) : no(reply, result);
  });

  addRoute(app, ROUTES.chooseReplyTexts, async ({ actor, personId, body, reply }) => {
    const { deletes, replyTexts } = body;
    const yes = deletes === undefined ? undefined : { replies: deletes };
    const result = await replies.chooseReplyTexts(actor, personId, replyTexts, yes);
    return result.ok ? { replyTexts: result.replyTexts } : no(reply, result);
  });

  addRoute(app, ROUTES.chooseTextsKeptFor, async ({ actor, personId, body, reply }) => {
    const { deletes } = body;
    const yes = deletes === undefined ? undefined : { replies: deletes };
    const result = await replies.chooseKeptFor(actor, personId, keptForIn(body), yes);
    if (!result.ok) return no(reply, result);
    const { keptFor, older, stayUntil } = result;
    return { textsKeptFor: keptFor, older, stayUntil: stayUntil?.toISOString() };
  });

  addRoute(app, ROUTES.lookedMyself, async ({ actor, personId, body, reply }) => {
    const result = await looks.lookedMyself(actor, personId, asJobId(body.look));
    return result.ok ? reply.code(204).send() : no(reply, result);
  });
}

/** What does not fit together is refused, and never guessed: it decides what is deleted. */
function keptForIn(body: {
  readonly keep: 'for-days' | 'until-deleted';
  readonly days?: number;
}): KeptFor {
  const { days, keep } = body;
  if (keep === 'for-days' && days !== undefined) return days;
  if (keep === 'until-deleted' && days === undefined) return keep;
  throw withStatus(400);
}

type No = Exclude<
  Extract<
    | PasteTextResult
    | ChooseKeptForResult
    | ChooseTextsResult
    | LookedMyselfResult
    | LookResult
    | ReplyResult
    | SayMeaningResult,
    { readonly ok: false }
  >,
  { readonly reason: 'too-often' }
>;

/** The words are for whoever has no page that says it better. */
function no(reply: FastifyReply, result: No): FastifyReply {
  switch (result.reason) {
    // One answer for all, so that nobody learns from it what there is.
    case 'no_such_person':
    case 'no_access':
    case 'no-such-reply':
      throw withStatus(404);
    case 'insufficient_right':
      throw withStatus(403);
    case 'only-the-owner':
      return refuse(reply, {
        statusCode: 403,
        message: 'Only the owner of this person may do this',
        reason: 'only-the-owner',
        details: {},
      });
    case 'changed-since':
      return refuse(reply, {
        statusCode: 409,
        message:
          'This is not as it was on your screen any more, so nothing was noted. Load the answer again first',
        reason: 'changed-since',
        details: {},
      });
    case 'letters-on-their-way':
      return refuse(reply, {
        statusCode: 409,
        message: 'Letters are on their way, so nothing was noted. Try again once that has ended',
        reason: 'letters-on-their-way',
        details: {},
      });
    case 'open-question':
      return refuse(reply, {
        statusCode: 409,
        message: 'Say first what became of the earlier letters. Until then, nothing was noted',
        reason: 'open-question',
        details: {},
      });
    case 'still-telling':
      return refuse(reply, {
        statusCode: 409,
        message:
          'The removal tool is still being told what somebody decided, so nothing was noted. Try again soon',
        reason: 'still-telling',
        details: {},
      });
    case 'has-text':
      return refuse(reply, {
        statusCode: 409,
        message: 'Unlisted has the text of this reply from the mailbox, so nothing was changed',
        reason: 'has-text',
        details: {},
      });
    case 'text-changed':
      return refuse(reply, {
        statusCode: 409,
        message: 'Somebody has changed the text of this reply since. Load it again first',
        reason: 'text-changed',
        details: {},
      });
    case 'texts-off':
      return refuse(reply, {
        statusCode: 409,
        message:
          'For this person, Unlisted keeps no text of replies. The owner can change that beside the mailbox',
        reason: 'texts-off',
        details: {},
      });
    case 'another-look':
      return refuse(reply, {
        statusCode: 409,
        message:
          'Unlisted has looked for replies again since, or is doing so now, so this does not count. ' +
          'Load the letters again',
        reason: 'another-look',
        details: {},
      });
    case 'set-up-not-finished':
      return refuse(reply, {
        statusCode: 409,
        message: 'Finish setting up first. Until then, Unlisted looks into no mailbox',
        reason: 'set-up-not-finished',
        details: {},
      });
    case 'mailbox-not-ready':
      return refuse(reply, {
        statusCode: 409,
        message: 'No mailbox is connected that has passed its test. Connect one, or test it again',
        reason: 'mailbox-not-ready',
        details: {},
      });
    case 'unreadable':
      return refuse(reply, {
        statusCode: 409,
        message: 'What is stored about this cannot be read right now',
        reason: 'unreadable',
        details: {},
      });
    case 'confirm-delete-replies':
      return refuse(reply, {
        statusCode: 409,
        message:
          'Texts go because of this, and Unlisted cannot bring them back. Say yes to that first',
        reason: 'confirm-delete-replies',
        details: { texts: result.replies },
      });
  }
}
