import {
  ROUTES,
  asRequestRef,
  type LetterId,
  type LetterName,
  type ShownOnPage,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { askToWait } from '../http/ask-to-wait.js';
import { addRoute, refuse, withStatus } from '../http/shared-route.js';
import type { LettersFromJobs } from './gone-by-folder.js';
import type { LetterAnswers } from './letter-answers.js';
import type { DecisionRefusal, LetterDecisions, Started } from './letter-decisions.js';

export interface LettersRoutesDependencies {
  readonly letterAnswers: LetterAnswers;
  readonly letterDecisions: LetterDecisions;
}

/**
 * The letters of a person: those that wait, what somebody decides about them, and those that went. The text
 * of a letter is personal data, so it is only in the answers to those who may see the person.
 */
export function installLettersRoutes(
  app: FastifyInstance,
  { letterAnswers, letterDecisions }: LettersRoutesDependencies,
  fromJobs: LettersFromJobs,
): void {
  addRoute(app, ROUTES.letters, async ({ actor, personId, reply }) =>
    answer(reply, await letterAnswers.letters(actor, personId, fromJobs.holdOf)),
  );

  addRoute(app, ROUTES.sending, async ({ actor, personId, reply }) =>
    answer(reply, await letterAnswers.sending(actor, personId, fromJobs)),
  );

  addRoute(app, ROUTES.sentLetters, async ({ actor, personId, query, reply }) =>
    answer(reply, await letterAnswers.sent(actor, personId, query.search)),
  );

  addRoute(app, ROUTES.sendLetters, async ({ actor, personId, body, reply }) => {
    const { basedOn, consent, letters, listVersion, mailbox, sendAllTheSame, setAside } = body;
    const result = await letterDecisions.send(actor, personId, {
      ...{ listVersion, profileVersion: basedOn, consent, mailbox },
      letters: letters.map(({ mayArriveTwice = false, ...letter }) => ({
        ...asShown(letter),
        mayArriveTwice,
      })),
      setAside: setAside.map(asShown),
      sendAllTheSame: sendAllTheSame ?? false,
    });
    if (!result.ok) return refuseDecision(reply, result);
    const now = await letterAnswers.sending(actor, personId, fromJobs);
    return answer(
      reply,
      now.ok && result.startedBefore ? { ok: true, answer: { ...now.answer, ...BEFORE } } : now,
    );
  });

  addRoute(app, ROUTES.sayWhatWent, async ({ actor, personId, body, reply }) => {
    const { letters, said, sendId } = body;
    const about = { sendId, said, letters: letters.map(asLetterId) };
    const result = await letterDecisions.answer(actor, personId, about, fromJobs);
    if (!result.ok) return refuseDecision(reply, result);
    return answer(reply, await letterAnswers.sending(actor, personId, fromJobs));
  });

  addRoute(app, ROUTES.sayWhichWent, async ({ actor, personId, body, reply }) => {
    const { cannotTell, didNotGo, sendId, went } = body;
    const about = {
      went: went.map(asLetterId),
      'did-not-go': didNotGo.map(asLetterId),
      'cannot-tell': cannotTell.map(asLetterId),
    };
    const result = await letterDecisions.answerList(actor, personId, { sendId, about }, fromJobs);
    if (!result.ok) return refuseDecision(reply, result);
    return answer(reply, await letterAnswers.sending(actor, personId, fromJobs));
  });

  addRoute(app, ROUTES.sayWhatCounts, async ({ actor, personId, body, reply }) => {
    const { countAsSent, sendAgain, sendId } = body;
    const about = {
      'send-again': sendAgain.map(asLetterId),
      'count-as-sent': countAsSent.map(asLetterId),
    };
    const result = await letterDecisions.answerList(actor, personId, { sendId, about }, fromJobs);
    if (!result.ok) return refuseDecision(reply, result);
    return answer(reply, await letterAnswers.sending(actor, personId, fromJobs));
  });

  addRoute(app, ROUTES.setAsideLetters, async ({ actor, personId, body, reply }) =>
    run(reply, await letterDecisions.setAside(actor, personId, body.letters.map(asShown))),
  );

  addRoute(app, ROUTES.markLetterSent, async ({ actor, personId, body, reply }) =>
    run(reply, await letterDecisions.markSent(actor, personId, asShown(body))),
  );

  addRoute(app, ROUTES.takeOutNotChosen, async ({ actor, personId, reply }) =>
    run(reply, await letterDecisions.takeOutNotChosen(actor, personId)),
  );
}

const BEFORE = { startedBefore: true } as const;

const asLetterId = ({ followUp, ref }: LetterName): LetterId => ({
  ref: asRequestRef(ref),
  ...(followUp === undefined ? {} : { followUp }),
});

const asShown = (letter: LetterName & { readonly fingerprint: string }): ShownOnPage => ({
  ...asLetterId(letter),
  fingerprint: letter.fingerprint,
});

const run = (reply: FastifyReply, result: Started) =>
  result.ok ? result.run : refuseDecision(reply, result);

function answer<Value>(
  reply: FastifyReply,
  result:
    | { readonly ok: true; readonly answer: Value }
    | {
        readonly ok: false;
        readonly reason: 'no_such_person' | 'no_access' | 'insufficient_right' | 'unreadable';
      },
): Value | FastifyReply {
  if (result.ok) return result.answer;
  if (result.reason !== 'unreadable') throw withStatus(statusOf(result.reason));
  return refuse(reply, {
    statusCode: 409,
    message: 'What is stored about this cannot be read right now',
    reason: 'unreadable',
    details: {},
  });
}

/** One answer for the first two, so that nobody learns from it that there is such a person. */
const statusOf = (reason: 'no_such_person' | 'no_access' | 'insufficient_right'): 403 | 404 =>
  reason === 'insufficient_right' ? 403 : 404;

/** The words are for whoever has no page that says it better. None of them names a letter. */
const MESSAGES = {
  'folder-unreadable':
    'The folder of this person cannot be read right now, so nobody knows which of the letters went for ' +
    'certain. Nothing was noted. Try again in a moment',
  'letters-changed': 'Something has changed since you looked. Load the letters again',
  'letters-on-their-way': 'Letters are being sent. Wait until that has ended',
  'look-failed':
    'The last look for replies has not got to its end, so a company may have answered. Wait for it if ' +
    'it is still on. Otherwise look again, set the reminders aside, or say that you have looked yourself',
  'mailbox-not-ready': 'The mailbox has not passed its test as it is saved now. Test it first',
  'no-consent': 'Nobody has agreed yet that letters are sent for this person',
  'nothing-to-send': 'Every letter was set aside, so there is nothing to send',
  'open-question': 'Say first what became of the letters of which nobody knows whether they went',
  'still-telling':
    'The removal tool is still being told what was said about some letters. Try again in a moment',
} as const;

/** The words are for whoever has no page that says it better. */
export function refuseDecision(reply: FastifyReply, result: DecisionRefusal): FastifyReply {
  switch (result.reason) {
    case 'no_such_person':
    case 'no_access':
    case 'insufficient_right':
      throw withStatus(statusOf(result.reason));
    case 'only-the-owner':
      return refuse(reply, {
        statusCode: 403,
        message: 'Only the owner of this person may do this',
        reason: 'only-the-owner',
        details: {},
      });
    case 'too-often':
      return askToWait(reply, result.seconds);
    case 'may-arrive-twice':
      return refuse(reply, {
        statusCode: 409,
        message:
          'Some of these went before, as somebody has said. Say of each whether it goes again',
        reason: 'may-arrive-twice',
        details: { letters: result.letters },
      });
    default:
      return refuse(reply, {
        statusCode: 409,
        message: MESSAGES[result.reason],
        reason: result.reason,
        details: {},
      });
  }
}
