import type { FormProblem, ReplyAnswer, RequestAnswer } from '@unlisted/core';
import { Refused, refuse } from './refused.js';
import { NOW, mapped, type PersonWorld, type World } from './world.js';

interface Given {
  readonly ref: string;
  readonly text: string;
  readonly sentMyself: string | undefined;
}

const change = (
  of: PersonWorld,
  ref: string,
  how: (request: RequestAnswer) => Partial<RequestAnswer>,
): void => {
  of.requests = of.requests.map((one) => (one.ref === ref ? { ...one, ...how(one) } : one));
};

const requestOf = (of: PersonWorld, ref: string): RequestAnswer => {
  const request = of.requests.find((one) => one.ref === ref);
  if (request === undefined) throw new Refused(404);
  return request;
};

/** Fails for every reason that the real server has and that follows from what is here. */
export function checkAnswer(of: PersonWorld, { ref, sentMyself, text }: Given): void {
  const request = requestOf(of, ref);
  const named = of.requests.filter((one) => text.includes(one.ref)).map((one) => one.ref);
  if (named.length > 0 && !named.includes(ref)) {
    throw new Refused(409, { refusal: { reason: 'which-request', details: { refs: named } } });
  }
  const isSame = of.replies.some((one) => one.ref === ref && one.content?.text === text);
  if (isSame) throw refuse('same-answer');
  const waits = request.waiting.find(({ followUp }) => followUp === undefined) ?? request.form;
  if (sentMyself !== undefined && waits?.fingerprint !== sentMyself) {
    throw refuse('letters-changed');
  }
  if (sentMyself === undefined && (waits !== undefined || of.cannotShowWaiting === true)) {
    throw refuse('still-waits');
  }
}

/** What the removal tool makes of some words. */
const kindOf = (text: string): string =>
  /deleted/i.test(text) ? 'done' : /identity/i.test(text) ? 'wants_id' : 'unclear';

export function noteAnswer(world: World, of: PersonWorld, { ref, text }: Given): void {
  const request = requestOf(of, ref);
  const kind = kindOf(text);
  const isKept = of.person.replyTexts !== 'nothing';
  const waitsToBeRead = kind === 'unclear';
  const line = {
    id: world.newId('reply'),
    ref,
    company: request.company,
    receivedAt: NOW,
    kind,
    isRead: false,
    waitsToBeRead,
    text: isKept ? 'pasted' : 'switched-off',
  } as const;
  const content = { sender: '', subject: '', text, isCut: false, hasAttachments: false };
  const reply: ReplyAnswer = {
    ...line,
    content: isKept ? content : undefined,
    answerToSendByHand: undefined,
  };
  of.replies = [...of.replies, reply];
  of.letters = of.letters.filter((one) => one.ref !== ref);
  change(of, ref, ({ sentAt, timeline }) => ({
    status: waitsToBeRead
      ? mapped('needs_you', 'Reply to read')
      : mapped('they_say_resolved', 'They say deleted'),
    toDo: waitsToBeRead ? 'read-reply' : undefined,
    sentAt: sentAt ?? NOW,
    answeredAt: NOW,
    next: undefined,
    waiting: [],
    form: undefined,
    timeline: [...timeline, { kind: 'reply', at: NOW, reply: line }],
  }));
}

/** As the real server gives it, but no hash: the browser has one only on a safe address. */
export const markOf = (text: string): string => {
  let sum = 7;
  for (const one of text) sum = (sum * 31 + (one.codePointAt(0) ?? 0)) % 1_000_003;
  return `${String(text.length)}-${String(sum)}`;
};

export const withMark = (reply: ReplyAnswer): ReplyAnswer =>
  reply.text === 'pasted' && reply.content !== undefined
    ? { ...reply, textMark: markOf(reply.content.text) }
    : reply;

/** The words of a reply, in the list and in the history of its request. */
export function pasteBeside(
  of: PersonWorld,
  replyId: string,
  text: string,
  insteadOf: string | undefined,
): ReplyAnswer {
  const reply = of.replies.find(({ id }) => id === replyId);
  if (reply === undefined) throw new Refused(404);
  if (of.person.replyTexts === 'nothing') throw refuse('texts-off');
  if (reply.text === 'kept') throw refuse('has-text');
  const { textMark } = withMark(reply);
  if (textMark !== undefined && textMark !== insteadOf && reply.content?.text !== text) {
    throw refuse('text-changed');
  }
  const pasted = {
    ...reply,
    text: 'pasted',
    content: { sender: '', subject: '', text, isCut: false, hasAttachments: false },
  } as const;
  of.replies = of.replies.map((one) => (one === reply ? pasted : one));
  change(of, reply.ref, ({ timeline }) => ({
    timeline: timeline.map((entry) =>
      entry.kind === 'reply' && entry.reply.id === replyId
        ? { ...entry, reply: { ...entry.reply, text: 'pasted' } }
        : entry,
    ),
  }));
  return withMark(pasted);
}

/** What somebody said about the form with this fingerprint, if it is the one that is there. */
export function checkForm(
  of: PersonWorld,
  ref: string,
  said: 'submitted' | FormProblem,
  fingerprint: string,
): void {
  const { form, formOnHold } = requestOf(of, ref);
  const shown = said === 'try-again' ? formOnHold : form?.fingerprint;
  if (shown !== fingerprint || (said === 'demands-id' && form?.canDemandId !== true)) {
    throw refuse('letters-changed');
  }
}

const heldForms = new WeakMap<PersonWorld, Map<string, RequestAnswer['form']>>();

export function noteForm(of: PersonWorld, ref: string, said: 'submitted' | FormProblem): void {
  const held = heldForms.get(of) ?? new Map<string, RequestAnswer['form']>();
  heldForms.set(of, held);
  change(of, ref, ({ expert, form, timeline }) => {
    switch (said) {
      case 'submitted':
        return {
          status: mapped('waiting_on_broker', 'Form submitted and waiting'),
          toDo: undefined,
          sentAt: NOW,
          form: undefined,
          timeline: [...timeline, { kind: 'form', at: NOW, text: form?.text }],
        };
      case 'demands-id':
        return {
          status: mapped('needs_escalation', 'Their only form demands ID'),
          toDo: 'identity',
          form: undefined,
          expert: { ...expert, state: 'id_wall' },
        };
      case 'broken':
      case 'asks-for-more':
        held.set(ref, form);
        return {
          status: mapped('needs_you', 'Form problem'),
          form: undefined,
          formOnHold: 'held-1',
        };
      case 'try-again':
        return {
          status: mapped('needs_you', 'Form needed'),
          form: held.get(ref),
          formOnHold: undefined,
        };
    }
  });
}
