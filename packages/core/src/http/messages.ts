import { EVENT_SEVERITY, type EventKind, type EventSeverity } from '../events/events.js';
import { route, type IsoTime } from './route.js';
import { id, list, object, oneOf, optional, text, yesOrNo, type Shape } from './shape.js';

/** A request that a message is about, by what it asks for. */
export interface MessageRequest {
  readonly ref: string;
  readonly company: string;
  /** Such as `firstLetters` or `identity`: a list of the event. */
  readonly about: string;
  /** Somebody still has to do something about it. */
  readonly isOpen: boolean;
}

export interface MessageAnswer {
  readonly id: string;
  readonly personId: string;
  readonly personName: string;
  readonly kind: EventKind;
  readonly severity: EventSeverity;
  readonly at: IsoTime;
  /** Of this account alone. It says nothing about whether the thing is done. */
  readonly isRead: boolean;
  readonly requests: readonly MessageRequest[];
  /** Why the work failed, and what to do next (`whyJobFailed`). Undefined for every other kind. */
  readonly why: string | undefined;
}

/** Where a message stood in the list. It moves to the top when something is added to it. */
export interface MessagePlaceAnswer {
  readonly id: string;
  /** Left out when it cannot be read. */
  readonly at?: IsoTime;
}

export interface MessagesAnswer {
  /** The newest first, 20 at a time. */
  readonly messages: readonly MessageAnswer[];
  /** All of the account's, and not only those of this page. */
  readonly unread: number;
  readonly damaged: number;
  /** For `markAllMessages`: what came after it stays as it is. */
  readonly newest: Required<MessagePlaceAnswer> | undefined;
  /** Where the next page begins. Undefined when there is nothing older. */
  readonly after: MessagePlaceAnswer | undefined;
}

/** Why a message did not reach a place outside the app. */
export type DeliveryProblemAnswer =
  'settings' | 'secret' | 'not-reached' | 'no-answer' | 'sign-in-refused' | 'refused' | 'other';

/** A place outside the app that gets messages. */
export interface ChannelAnswer {
  readonly id: string;
  readonly kind: 'ntfy';
  readonly isEnabled: boolean;
  readonly kinds: readonly EventKind[];
  readonly server: string;
  readonly topic: string;
  /** Something to sign in with is stored. It is never shown again. */
  readonly signsIn: boolean;
  readonly failure: { readonly at: IsoTime; readonly problem: DeliveryProblemAnswer } | undefined;
}

export interface ChannelsAnswer {
  readonly channels: readonly ChannelAnswer[];
  /** The ntfy server that whoever runs the app has set. Without one, a new channel has to name its own. */
  readonly appServer: string | undefined;
  readonly damaged: number;
}

const time = text(40);
const as = oneOf('read', 'unread');
/** All that this version has, so that a new kind needs no change here. */
const kinds: Shape<readonly EventKind[]> = list(
  oneOf(...(Object.keys(EVENT_SEVERITY) as EventKind[])),
  50,
);

export const messageRoutes = {
  messages: route<MessagesAnswer>()({
    method: 'GET',
    url: '/api/messages',
    access: 'signed-in',
    /** `after` and `afterTime` are the `after` of the page before. */
    query: object({
      show: optional(oneOf('unread')),
      after: optional(id),
      afterTime: optional(time),
    }),
  }),
  /** Marks it as read. */
  openMessage: route<MessageAnswer>()({
    method: 'POST',
    url: '/api/messages/:messageId/open',
    access: 'signed-in',
  }),
  markMessage: route<undefined>()({
    method: 'PUT',
    url: '/api/messages/:messageId',
    access: 'signed-in',
    body: object({ as }),
  }),
  markAllMessages: route<undefined>()({
    method: 'PUT',
    url: '/api/messages',
    access: 'signed-in',
    body: object({ as, newest: object({ id, at: time }) }),
  }),
  channels: route<ChannelsAnswer>()({
    method: 'GET',
    url: '/api/channels',
    access: 'signed-in',
  }),
  /** Without a server it is `appServer`, and without a topic the app makes one up. */
  addChannel: route<ChannelAnswer>()({
    method: 'POST',
    url: '/api/channels',
    access: 'signed-in',
    body: object({
      kind: oneOf('ntfy'),
      server: optional(text(1000)),
      topic: optional(text(100)),
      /** Only ever goes in. */
      token: optional(text(1000)),
    }),
  }),
  chooseForChannel: route<ChannelAnswer>()({
    method: 'PUT',
    url: '/api/channels/:channelId',
    access: 'signed-in',
    body: object({ isEnabled: optional(yesOrNo), kinds: optional(kinds) }),
  }),
  removeChannel: route<undefined>()({
    method: 'DELETE',
    url: '/api/channels/:channelId',
    access: 'signed-in',
  }),
  testChannel: route<{ readonly problem: DeliveryProblemAnswer | undefined }>()({
    method: 'POST',
    url: '/api/channels/:channelId/test',
    access: 'signed-in',
  }),
} as const;
