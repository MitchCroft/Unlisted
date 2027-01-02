import { Secret, checkAllowable, passwordProblems } from '@unlisted/core';
import type { AccountAnswer, ChannelAnswer, MessageAnswer, WhoIsSignedIn } from '@unlisted/core';
import type { Answers } from './answers.js';
import { Refused, refuse } from './refused.js';
import { pointsWith, trailPage, type OtherAccount, type World } from './world.js';

const who = (world: World): WhoIsSignedIn => ({
  id: world.accountId,
  displayName: world.displayName,
  email: 'zoe@example.org',
  role: world.role,
  signedInWith: world.signedInWith,
  canChangePassword: world.takesPasswords && world.canDisconnect,
});

/** All accounts, with that of whoever is signed in. */
function accountsOf(world: World): readonly AccountAnswer[] {
  const { takesPasswords, service, adminGroup, canDisconnect, connectedWith } = world;
  const own: OtherAccount = {
    ...{ id: world.accountId, displayName: world.displayName, email: 'zoe@example.org' },
    ...{ role: world.role, status: 'active' },
    has: [
      ...(canDisconnect ? (['password'] as const) : []),
      ...(connectedWith === undefined ? [] : (['service'] as const)),
    ],
  };
  const all = [...world.otherAccounts, own].map(({ has, ...its }) => {
    const isOfService = service !== undefined && has.includes('service');
    const password = has.includes('password');
    return {
      ...its,
      signsInWith: {
        ...{ password, service: isOfService },
        anotherService: has.includes('another-service'),
      },
      canSignIn: its.status === 'active' && ((password && takesPasswords) || isOfService),
      serviceDecides: isOfService && adminGroup !== undefined,
    };
  });
  const admins = all.filter(({ role, canSignIn }) => role === 'admin' && canSignIn);
  return all.map((its) => ({ ...its, isLastAdmin: admins.length === 1 && admins[0] === its }));
}

/** What both sides refuse is refused here as well. */
function changeAccount(
  world: World,
  id: string,
  to: Partial<Pick<OtherAccount, 'role' | 'status'>>,
): undefined {
  if (world.role !== 'admin') throw new Refused(403);
  const its = accountsOf(world).find((each) => each.id === id);
  if (its === undefined) throw new Refused(404);
  if (to.role !== undefined && its.serviceDecides) throw refuse('service-decides');
  if (its.isLastAdmin && (to.role === 'user' || to.status === 'disabled')) {
    throw refuse('last-admin');
  }
  if (id !== world.accountId) {
    world.otherAccounts = world.otherAccounts.map((each) =>
      each.id === id ? { ...each, ...to } : each,
    );
  } else if (to.status === 'disabled') world.signedIn = false;
  else world.role = to.role ?? world.role;
  return undefined;
}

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

function connect(
  world: World,
  typed: { readonly password: string; readonly withoutAdminRight?: boolean },
): void {
  const { waits, losesAdminRight } = world;
  if (waits === undefined) throw refuse('nothing-to-connect');
  if (typed.password === WRONG) throw refuse('wrong-password', 403);
  if (losesAdminRight && typed.withoutAdminRight !== true) throw refuse('loses-admin-right');
  if (losesAdminRight) world.role = 'user';
  Object.assign(world, { connectedWith: { email: waits.email }, waits: undefined });
}

function firstPasswordOf(world: World): 'after-sign-in' | 'now' | undefined {
  const { connectedWith, canDisconnect, takesPasswords, hasSignedInAnew } = world;
  if (connectedWith === undefined || canDisconnect || !takesPasswords) return undefined;
  return hasSignedInAnew ? 'now' : 'after-sign-in';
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
  | 'changePassword'
  | 'makeFirstAdmin'
  | 'beginAtService'
  | 'signInSettings'
  | 'whoWaits'
  | 'connectAndSignIn'
  | 'ownService'
  | 'beginToConnect'
  | 'connectOwn'
  | 'disconnectOwn'
  | 'beginFirstPassword'
  | 'chooseFirstPassword'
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
  | 'accounts'
  | 'disableAccount'
  | 'enableAccount'
  | 'setRole'
  | 'allowedMailServers'
  | 'allowMailServer'
  | 'takeBackMailServer'
  | 'ownTrail'
  | 'refusedSignIns'
> = {
  ownTrail: ({ world, asks: { query } }) => trailPage(world, world.ownTrail, query?.after),

  refusedSignIns: ({ world }) => ({
    ...world.refusedSignIns,
    keptForDays: world.auditKeptForDays,
  }),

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

  accounts: ({ world }) => {
    if (world.role !== 'admin') throw new Refused(403);
    const { takesPasswords, service, adminGroup } = world;
    return {
      accounts: accountsOf(world),
      takesPasswords,
      service: service && { name: service.name, adminGroup },
    };
  },
  disableAccount: ({ world, asks: { params } }) =>
    changeAccount(world, params.account, { status: 'disabled' }),
  enableAccount: ({ world, asks: { params } }) =>
    changeAccount(world, params.account, { status: 'active' }),
  setRole: ({ world, asks: { params, body } }) =>
    changeAccount(world, params.account, { role: body.role }),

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

  changePassword: ({ world, asks: { body } }) => {
    if (!world.takesPasswords) throw refuse('passwords-off', 403);
    if (!world.canDisconnect) throw refuse('no-password');
    const problems = passwordProblems(new Secret(body.newPassword));
    if (problems.length > 0) {
      throw new Refused(400, {
        problems: problems.map((each) => ({ ...each, field: 'newPassword' })),
      });
    }
    if (body.oldPassword === WRONG) throw refuse('wrong-password', 403);
    world.signedInWith = 'local';
    return undefined;
  },

  makeFirstAdmin: ({ world, asks: { body } }) => {
    if (!(world.takesCode ?? world.needsFirstAdmin)) throw refuse('nothing-to-set-up');
    if (body.code === WRONG) throw refuse('wrong-code', 403);
    if (body.email === world.addressFromService && body.evenIfSecond !== true) {
      throw refuse('will-be-second-account');
    }
    Object.assign(world, { needsFirstAdmin: false, takesCode: false });
    world.displayName = body.displayName;
    return undefined;
  },

  beginAtService: ({ world }) => {
    if (world.service === undefined) throw refuse('no-service');
    return { goTo: AT_THE_SERVICE };
  },
  signInSettings: ({ world }) => world.signInSettings,

  whoWaits: ({ world }) => {
    if (world.service === undefined) throw refuse('no-service');
    return { waits: world.waits };
  },

  connectAndSignIn: ({ world, asks: { body } }) => {
    connect(world, body);
    Object.assign(world, { signedIn: true, signedInWith: 'service' });
    return undefined;
  },

  ownService: ({ world }) => {
    const { service, connectedWith, canDisconnect, takesPasswords, waits } = world;
    return {
      service: service && {
        ...{ name: service.name, connectedWith, waits },
        canDisconnect: connectedWith !== undefined && canDisconnect && takesPasswords,
        firstPassword: firstPasswordOf(world),
      },
    };
  },

  beginToConnect: ({ world }) => {
    if (world.service === undefined) throw refuse('no-service');
    return { goTo: AT_THE_SERVICE };
  },

  connectOwn: ({ world, asks: { body } }) => {
    connect(world, body);
    return undefined;
  },

  disconnectOwn: ({ world, asks: { body } }) => {
    if (!world.takesPasswords || !world.canDisconnect) throw refuse('no-other-way');
    if (body.password === WRONG) throw refuse('wrong-password', 403);
    Object.assign(world, { connectedWith: undefined, signedInWith: 'local' });
    return undefined;
  },

  beginFirstPassword: ({ world }) => {
    if (world.service === undefined) throw refuse('no-service');
    if (firstPasswordOf(world) === undefined) throw refuse('has-password');
    return { goTo: AT_THE_SERVICE };
  },

  chooseFirstPassword: ({ world, asks: { body } }) => {
    const next = firstPasswordOf(world);
    if (next === undefined) throw refuse('has-password');
    if (next === 'after-sign-in') throw refuse('sign-in-again');
    const problems = passwordProblems(new Secret(body.password));
    if (problems.length > 0) throw new Refused(400, { problems });
    Object.assign(world, { canDisconnect: true, hasSignedInAnew: false, signedInWith: 'local' });
    return undefined;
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
