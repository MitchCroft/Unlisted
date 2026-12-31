import type { ChannelAnswer, MessageAnswer, WhoIsSignedIn } from '@unlisted/core';
import type { Answers } from './answers.js';
import { Refused } from './refused.js';
import type { World } from './world.js';

const who = ({ signedIn, displayName, needsSetup }: World): WhoIsSignedIn =>
  signedIn ? { signedIn, displayName, role: 'admin' } : { signedIn, needsSetup };

function changeMessage(world: World, id: string, isRead: boolean): MessageAnswer {
  const found = world.messages.find((message) => message.id === id);
  if (found === undefined) throw new Refused(404);
  const changed = { ...found, isRead };
  world.messages = world.messages.map((message) => (message === found ? changed : message));
  return changed;
}

function channel(world: World, id: string): ChannelAnswer {
  const found = world.channels.find((one) => one.id === id);
  if (found === undefined) throw new Refused(404);
  return found;
}

/** The password that is always wrong here. Every other one is right. */
export const WRONG_PASSWORD = 'wrong';

export const accountAnswers: Answers<
  | 'whoIsSignedIn'
  | 'signIn'
  | 'signOut'
  | 'makeFirstAdmin'
  | 'messages'
  | 'openMessage'
  | 'markMessage'
  | 'markAllMessages'
  | 'channels'
  | 'addChannel'
  | 'chooseForChannel'
  | 'removeChannel'
  | 'testChannel'
> = {
  whoIsSignedIn: ({ world }) => who(world),

  signIn: ({ world, asks: { body } }) => {
    if (body.password === WRONG_PASSWORD) throw new Refused(401);
    world.signedIn = true;
    return who(world);
  },

  signOut: ({ world }) => {
    world.signedIn = false;
    return undefined;
  },

  makeFirstAdmin: ({ world, asks: { body } }) => {
    if (!world.needsSetup) throw new Refused(404);
    Object.assign(world, { signedIn: true, needsSetup: false, displayName: body.displayName });
    return who(world);
  },

  messages: ({ world, asks: { query } }) => {
    const [newest] = world.messages;
    return {
      messages: world.messages.filter(({ isRead }) => query?.show !== 'unread' || !isRead),
      unread: world.messages.filter(({ isRead }) => !isRead).length,
      damaged: 0,
      newest: newest && { id: newest.id, at: newest.at },
      after: undefined,
    };
  },

  openMessage: ({ world, asks: { params } }) => changeMessage(world, params.messageId, true),

  markMessage: ({ world, asks: { params, body } }) => {
    changeMessage(world, params.messageId, body.as === 'read');
    return undefined;
  },

  markAllMessages: ({ world, asks: { body } }) => {
    world.messages = world.messages.map((message) =>
      message.at > body.newest.at ? message : { ...message, isRead: body.as === 'read' },
    );
    return undefined;
  },

  channels: ({ world }) => ({ channels: world.channels, damaged: 0 }),

  addChannel: ({ world, asks: { body } }) => {
    const added: ChannelAnswer = {
      id: world.newId('channel'),
      kind: body.kind,
      isEnabled: true,
      kinds: ['action_needed'],
      server: body.server ?? 'https://ntfy.example.org',
      topic: body.topic ?? 'made-up-topic',
      signsIn: body.token !== undefined,
      failure: undefined,
    };
    world.channels = [...world.channels, added];
    return added;
  },

  chooseForChannel: ({ world, asks: { params, body } }) => {
    const found = channel(world, params.channelId);
    const changed = { ...found, ...body };
    world.channels = world.channels.map((one) => (one === found ? changed : one));
    return changed;
  },

  removeChannel: ({ world, asks: { params } }) => {
    const found = channel(world, params.channelId);
    world.channels = world.channels.filter((one) => one !== found);
    return undefined;
  },

  testChannel: ({ world, asks: { params } }) => ({
    problem: channel(world, params.channelId).failure?.problem,
  }),
};
