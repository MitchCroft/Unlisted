import {
  KINDS_SENT_OUTSIDE,
  MOST_CHANNELS,
  Secret,
  checkAllowable,
  checkNewLogin,
  passwordProblems,
} from '@unlisted/core';
import type { AccountAnswer, ChannelAnswer, MessageAnswer, WhoIsSignedIn } from '@unlisted/core';
import type { Answers } from './answers.js';
import { Refused, refuse } from './refused.js';
import {
  NOW,
  pointsWith,
  trailPage,
  type OtherAccount,
  type PretendInvitation,
  type World,
} from './world.js';

const who = (world: World): WhoIsSignedIn => ({
  id: world.accountId,
  displayName: world.displayName,
  email: world.email,
  role: world.role,
  signedInWith: world.signedInWith,
  canChangePassword: world.takesPasswords && world.canDisconnect,
});

/** All accounts, with that of whoever is signed in. */
function accountsOf(world: World): readonly AccountAnswer[] {
  const { takesPasswords, service, adminGroup, canDisconnect, connectedWith, passwordLinks } =
    world;
  const own: OtherAccount = {
    ...{ id: world.accountId, displayName: world.displayName, email: world.email },
    ...{ role: world.role, status: 'active' },
    has: [
      ...(canDisconnect ? (['password'] as const) : []),
      ...(connectedWith === undefined ? [] : (['service'] as const)),
    ],
  };
  const all = [...world.otherAccounts, own].map(({ id, displayName, email, role, status, has }) => {
    const its = { id, displayName, email, role, status };
    const isOfService = service !== undefined && has.includes('service');
    const password = has.includes('password');
    const link = takesPasswords ? passwordLinks.find(({ account }) => account === id) : undefined;
    return {
      ...its,
      signsInWith: has,
      canSignIn: status === 'active' && ((password && takesPasswords) || isOfService),
      serviceDecides: isOfService && adminGroup !== undefined,
      passwordLink: link && { id: link.id, endsAt: link.endsAt },
    };
  });
  const admins = all.filter(({ role, canSignIn }) => role === 'admin' && canSignIn);
  return all.map((its) => ({ ...its, isLastAdmin: admins.length === 1 && admins[0] === its }));
}

function endPasswordLink(world: World, account: string): void {
  world.passwordLinks = world.passwordLinks.filter((each) => each.account !== account);
}

/** What both sides refuse is refused here as well. */
function changeAccount(
  world: World,
  id: string,
  to: Partial<Pick<OtherAccount, 'role' | 'status'>>,
): void {
  if (world.role !== 'admin') throw new Refused(403);
  const its = accountsOf(world).find((each) => each.id === id);
  if (its === undefined) throw new Refused(404);
  if (to.role !== undefined && its.serviceDecides) throw refuse('service-decides');
  if (its.isLastAdmin && (to.role === 'user' || to.status === 'disabled')) {
    throw refuse('last-admin');
  }
  if (to.role === 'admin' || to.status === 'disabled') endPasswordLink(world, id);
  if (id !== world.accountId) {
    world.otherAccounts = world.otherAccounts.map((each) =>
      each.id === id ? { ...each, ...to } : each,
    );
  } else if (to.status === 'disabled') world.signedIn = false;
  else world.role = to.role ?? world.role;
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

const MESSAGES_ON_A_PAGE = 20;
/** What the app makes up in the place of a topic that nobody typed. */
export const MADE_TOPIC = 'made-up-topic-that-nobody-can-guess-0001';

/** Some of what the server refuses, in its words. */
function checkTarget({
  server,
  topic,
}: {
  readonly server?: string | undefined;
  readonly topic?: string;
}): void {
  const problems = [
    ...(server === undefined
      ? [{ field: 'server', message: 'is missing. Enter the address of your ntfy server' }]
      : server.startsWith('https://')
        ? []
        : [{ field: 'server', message: 'has to begin with https' }]),
    ...(topic === undefined || /^[-_A-Za-z0-9]{1,64}$/.test(topic)
      ? []
      : [{ field: 'topic', message: 'can have only letters from a to z, digits, - and _' }]),
  ];
  if (problems.length > 0) throw new Refused(400, { problems });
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

const same = (one: string, other: string) =>
  one.trim().toLowerCase() === other.trim().toLowerCase();

/** Everybody else who signs in here is the one who was there before. */
function becomeWhoUsedALink(world: World, email: string): void {
  const found = world.otherAccounts.find(
    (each) => each.hasNewPassword === true && same(each.email, email),
  );
  if (found === undefined) return;
  const { id: accountId, displayName, role } = found;
  const before = accountsOf(world).find(({ id }) => id === world.accountId);
  world.otherAccounts = world.otherAccounts.filter((each) => each !== found);
  if (before !== undefined) {
    const { signsInWith: has, id, displayName: name, email: address, status } = before;
    const own = { id, displayName: name, email: address, role: before.role, status, has };
    world.otherAccounts = [...world.otherAccounts, own];
  }
  Object.assign(world, { accountId, displayName, role, email: found.email });
  // Nobody is in it here.
  world.people.clear();
}

const linkOver = () =>
  new Refused(409, {
    problemCode: 'SIGNIN-18',
    refusal: { reason: 'link-over', details: {} },
  });

function invitationOf(world: World, token: string): PretendInvitation {
  if (!world.takesPasswords) throw refuse('passwords-off', 403);
  const found = world.invitations.find((each) => each.token === token && each.isOpen);
  if (found === undefined) throw linkOver();
  return found;
}

/** Whose password the link with this token changes. */
function whoseLink(world: World, token: string): AccountAnswer | undefined {
  if (!world.takesPasswords) throw refuse('passwords-off', 403);
  const link = world.passwordLinks.find((each) => each.token === token);
  return accountsOf(world).find(({ id }) => id === link?.account);
}

const hasAccount = (world: World, email: string) =>
  accountsOf(world).some((each) => same(each.email, email));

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
  | 'invitations'
  | 'invite'
  | 'withdrawInvitation'
  | 'lookAtLink'
  | 'acceptInvitation'
  | 'makePasswordLink'
  | 'withdrawPasswordLink'
  | 'usePasswordLink'
  | 'whoWaits'
  | 'connectAndSignIn'
  | 'ownService'
  | 'beginToConnect'
  | 'connectOwn'
  | 'disconnectOwn'
  | 'beginFirstPassword'
  | 'chooseFirstPassword'
  | 'messages'
  | 'unreadMessages'
  | 'openMessage'
  | 'markMessage'
  | 'markAllMessages'
  | 'channels'
  | 'addChannel'
  | 'changeChannel'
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
  disableAccount: ({ world, asks: { params } }) => {
    changeAccount(world, params.account, { status: 'disabled' });
    return undefined;
  },
  enableAccount: ({ world, asks: { params } }) => {
    changeAccount(world, params.account, { status: 'active' });
    return undefined;
  },
  setRole: ({ world, asks: { params, body } }) => {
    changeAccount(world, params.account, { role: body.role });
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
    becomeWhoUsedALink(world, body.email);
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

  invitations: ({ world }) => ({
    invitations: world.invitations.map(({ id, email, endsAt, isOpen }) => ({
      ...{ id, email, endsAt, isOpen: isOpen && world.takesPasswords },
    })),
    damaged: world.damagedLinks,
    takesPasswords: world.takesPasswords,
  }),
  invite: ({ world, asks: { body } }) => {
    if (!world.takesPasswords) throw refuse('passwords-off', 403);
    const email = body.email.trim();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
      const message = 'The email address is not complete.';
      throw new Refused(400, { problems: [{ field: 'email', message }] });
    }
    if (hasAccount(world, email)) throw refuse('address-has-account');
    const token = world.newId('made-up-token');
    const endsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const made = { id: world.newId('link'), email, endsAt, isOpen: true, token };
    const others = world.invitations.filter((each) => !same(each.email, email));
    world.invitations = [made, ...others];
    return { id: made.id, link: `https://unlisted.example.org/link#${token}`, endsAt };
  },
  withdrawInvitation: ({ world, asks: { params } }) => {
    const isIt = ({ id }: { readonly id?: string | undefined }) => id === params.invitation;
    if (![...world.invitations, ...world.damagedLinks].some(isIt)) throw new Refused(404);
    world.invitations = world.invitations.filter((each) => !isIt(each));
    world.damagedLinks = world.damagedLinks.filter((each) => !isIt(each));
    return undefined;
  },
  lookAtLink: ({ world, asks: { body } }) => {
    const its = whoseLink(world, body.token);
    return its === undefined
      ? { purpose: 'invitation', email: invitationOf(world, body.token).email }
      : { purpose: 'new-password', displayName: its.displayName, email: its.email };
  },
  acceptInvitation: ({ world, asks: { body } }) => {
    const found = invitationOf(world, body.token);
    const { displayName } = body;
    const password = new Secret(body.password);
    const checked = checkNewLogin({ displayName, email: found.email, password });
    if (!checked.ok) throw new Refused(400, { problems: checked.problems });
    if (hasAccount(world, found.email)) throw refuse('address-has-account');
    world.invitations = world.invitations.filter((each) => each !== found);
    world.otherAccounts = [
      ...world.otherAccounts,
      {
        ...{ id: world.newId('account'), displayName, email: found.email, role: 'user' },
        ...{ status: 'active', has: ['password'], hasNewPassword: true },
      },
    ];
    return undefined;
  },

  makePasswordLink: ({ world, asks: { params } }) => {
    if (world.role !== 'admin') throw new Refused(403);
    if (!world.takesPasswords) throw refuse('passwords-off', 403);
    const its = accountsOf(world).find(({ id }) => id === params.account);
    if (its === undefined) throw new Refused(404);
    if (its.id === world.accountId) throw refuse('own-account');
    if (its.status === 'disabled') throw refuse('account-not-active');
    if (!its.signsInWith.includes('password')) throw refuse('no-password');
    endPasswordLink(world, its.id);
    const token = world.newId('made-up-token');
    const endsAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const made = { id: world.newId('link'), account: its.id, endsAt, token };
    world.passwordLinks = [...world.passwordLinks, made];
    return { id: made.id, link: `https://unlisted.example.org/link#${token}`, endsAt };
  },
  withdrawPasswordLink: ({ world, asks: { params } }) => {
    if (world.role !== 'admin') throw new Refused(403);
    const found = world.passwordLinks.find(({ id }) => id === params.link);
    if (found === undefined) throw new Refused(404);
    endPasswordLink(world, found.account);
    return undefined;
  },
  usePasswordLink: ({ world, asks: { body } }) => {
    const its = whoseLink(world, body.token);
    if (its === undefined) throw linkOver();
    const problems = passwordProblems(new Secret(body.password));
    if (problems.length > 0) throw new Refused(400, { problems });
    endPasswordLink(world, its.id);
    world.otherAccounts = world.otherAccounts.map((each) =>
      each.id === its.id ? { ...each, hasNewPassword: true } : each,
    );
    // Every session of the account ends.
    if (its.id === world.accountId) world.signedIn = false;
    return undefined;
  },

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
    const all = world.messages.filter(({ isRead }) => query?.show !== 'unread' || !isRead);
    const last = query?.after;
    const from = last === undefined ? 0 : world.messages.findIndex(({ id }) => id === last) + 1;
    if (last !== undefined && from === 0) throw refuse('changed-since');
    const older = all.filter((message) => world.messages.indexOf(message) >= from);
    const messages = older.slice(0, MESSAGES_ON_A_PAGE);
    const [newest] = messages;
    const end = older.length > messages.length ? messages.at(-1) : undefined;
    return {
      messages,
      unread: world.messages.filter(({ isRead }) => !isRead).length,
      damaged: world.damagedMessages,
      newest: newest && { id: newest.id, at: newest.at },
      after: end && { id: end.id, at: end.at },
    };
  },

  unreadMessages: ({ world }) => ({
    unread: world.messages.filter(({ isRead }) => !isRead).length,
  }),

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

  channels: ({ world }) => ({
    channels: world.channels,
    appServer: world.appServer,
    damaged: world.damagedChannels,
  }),

  addChannel: ({ world, asks: { body } }) => {
    const server = body.server ?? world.appServer;
    if (world.channels.length >= MOST_CHANNELS) {
      const details = { most: MOST_CHANNELS };
      throw new Refused(409, { refusal: { reason: 'too-many-channels', details } });
    }
    checkTarget({ ...body, server });
    const added: ChannelAnswer = {
      id: world.newId('channel'),
      kind: body.kind,
      isEnabled: true,
      kinds: KINDS_SENT_OUTSIDE,
      server,
      failure: undefined,
    };
    world.channels = [...world.channels, added];
    return { channel: added, madeTopic: body.topic === undefined ? MADE_TOPIC : undefined };
  },

  changeChannel: ({ world, asks: { params, body } }) => {
    const found = channel(world, params.channelId);
    checkTarget(body);
    if (body.topic === undefined) {
      throw new Refused(400, {
        problems: [{ field: 'topic', message: 'has to be entered again' }],
      });
    }
    const changed = { ...found, server: body.server, failure: undefined };
    world.channels = world.channels.map((one) => (one === found ? changed : one));
    return changed;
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

  testChannel: ({ world, asks: { params } }) => {
    const found = channel(world, params.channelId);
    world.testMessages += 1;
    if (world.testMessages > 5) {
      throw new Refused(429, { refusal: { reason: 'wait', details: { seconds: 1800 } } });
    }
    const problem = world.testFails;
    const failure = problem && { at: NOW, problem };
    world.channels = world.channels.map((one) => (one === found ? { ...found, failure } : one));
    return { problem };
  },
};
