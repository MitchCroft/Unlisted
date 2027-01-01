import { checkAllowable } from '@unlisted/core';
import type { ChannelAnswer, MessageAnswer, WhoIsSignedIn } from '@unlisted/core';
import type { Answers } from './answers.js';
import { Refused, refuse } from './refused.js';
import { pointsWith, type World } from './world.js';

const who = ({ accountId, displayName, role, signedInWith }: World): WhoIsSignedIn => ({
  id: accountId,
  displayName,
  email: 'zoe@example.org',
  role,
  signedInWith,
});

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

/** Where the button of the sign-in service leads. */
export const AT_THE_SERVICE = 'https://auth.example.org/login?state=made-up';
/** Where somebody signs out there, and what it has to send back. */
export const SIGN_OUT_THERE = {
  goTo: 'https://auth.example.org/end-session?state=made-up-state',
  sentBackWith: 'made-up-state',
} as const;

/** The password and the code that are always wrong here. Every other one is right. */
export const WRONG = 'wrong';

export const accountAnswers: Answers<
  | 'door'
  | 'whoIsSignedIn'
  | 'signIn'
  | 'signOut'
  | 'makeFirstAdmin'
  | 'beginAtService'
  | 'signInSettings'
  | 'messages'
  | 'openMessage'
  | 'markMessage'
  | 'markAllMessages'
  | 'channels'
  | 'addChannel'
  | 'chooseForChannel'
  | 'removeChannel'
  | 'testChannel'
  | 'peopleOnHold'
  | 'startCheck'
  | 'useWhatIsThere'
  | 'allowedMailServers'
  | 'allowMailServer'
  | 'takeBackMailServer'
> = {
  startCheck: ({ world, asks: { query } }) => {
    const found = world.checks.length > 1 ? world.checks.shift() : world.checks[0];
    return { address: query?.openedAt ?? '', hasMailboxes: false, points: pointsWith(found ?? {}) };
  },

  peopleOnHold: ({ world }) => ({ people: world.onHold }),

  useWhatIsThere: ({ world, asks: { params, body } }) => {
    const held = world.onHold.find(({ id }) => id === params.held);
    if (held === undefined) throw new Refused(404);
    if (held.fingerprint !== body.fingerprint) throw refuse('changed-since');
    if (body.fingerprint === undefined && body.fromNothing !== true) throw new Refused(400);
    world.onHold = world.onHold.filter((one) => one !== held);
    return undefined;
  },

  allowedMailServers: ({ world }) => world.allowedServers,

  allowMailServer: ({ world, asks: { body } }) => {
    const { servers, unreadable } = world.allowedServers;
    const checked = checkAllowable(body, [3000]);
    if (!checked.ok) throw new Refused(400, { problems: checked.problems });
    const number = Math.max(0, ...servers.map((its) => its.number), ...unreadable) + 1;
    const added = { number, ...checked.server, mailboxes: 0 };
    world.allowedServers = { servers: [...servers, added], unreadable };
    return undefined;
  },

  takeBackMailServer: ({ world, asks: { params, body } }) => {
    const { servers, unreadable } = world.allowedServers;
    const number = Number(params.server);
    const its = servers.find((server) => server.number === number);
    if (its === undefined && !unreadable.includes(number)) throw new Refused(404);
    const mailboxes = its?.mailboxes ?? 0;
    if (mailboxes !== body.mailboxes) {
      throw new Refused(409, {
        refusal: { reason: 'confirm-take-back', details: { mailboxes } },
      });
    }
    world.allowedServers = {
      servers: servers.filter((server) => server !== its),
      unreadable: unreadable.filter((one) => one !== number),
    };
    return undefined;
  },

  door: ({ world }) => ({
    needsFirstAdmin: world.needsFirstAdmin,
    takesCode: world.takesCode ?? world.needsFirstAdmin,
    takesPasswords: world.takesPasswords,
    service: world.service,
    needsHttps: world.needsHttps,
  }),

  whoIsSignedIn: ({ world }) => who(world),

  signIn: ({ world, asks: { body } }) => {
    if (!world.takesPasswords) throw refuse('passwords-off', 403);
    if (body.password === WRONG) throw refuse('wrong-login', 401);
    Object.assign(world, { signedIn: true, signedInWith: 'local' });
    return who(world);
  },

  signOut: ({ world }) => {
    world.signedIn = false;
    return world.signedInWith === 'service' ? world.signOutAtService : undefined;
  },

  makeFirstAdmin: ({ world, asks: { body } }) => {
    if (!world.needsFirstAdmin) throw refuse('nothing-to-set-up');
    if (body.code === WRONG) throw refuse('wrong-code', 403);
    world.needsFirstAdmin = false;
    world.displayName = body.displayName;
    return undefined;
  },

  beginAtService: ({ world }) => {
    if (world.service === undefined) throw refuse('no-service');
    return { goTo: AT_THE_SERVICE };
  },
  signInSettings: ({ world }) => world.signInSettings,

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

  channels: ({ world }) => ({ channels: world.channels, appServer: world.appServer, damaged: 0 }),

  addChannel: ({ world, asks: { body } }) => {
    const server = body.server ?? world.appServer;
    if (server === undefined) throw refuse('no-channel-server');
    const added: ChannelAnswer = {
      id: world.newId('channel'),
      kind: body.kind,
      isEnabled: true,
      kinds: ['action_needed'],
      server,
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
