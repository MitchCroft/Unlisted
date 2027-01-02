import type { ChannelField, PreparedChannel, Secret, TypedFields } from '@unlisted/core';
import { readServerAddress } from '@unlisted/outbound';
import { toSealed, type SignIn } from './sealed.js';

export const FIELDS: readonly ChannelField[] = [
  {
    name: 'server',
    label: 'Server',
    hint: 'The address of an ntfy server, such as https://ntfy.example.org',
    isSecret: false,
    isOptional: false,
  },
  {
    name: 'topic',
    label: 'Topic',
    hint: 'Whoever knows it can often read the messages, so nobody should be able to guess it',
    isSecret: true,
    isOptional: false,
  },
  {
    name: 'token',
    label: 'Access token',
    hint: 'Only if the server asks for one',
    isSecret: true,
    isOptional: true,
  },
  {
    name: 'username',
    label: 'Username',
    hint: 'In place of an access token',
    isSecret: true,
    isOptional: true,
  },
  { name: 'password', label: 'Password', isSecret: true, isOptional: true },
];

/** As ntfy's documentation has it. */
const TOPIC = /^[-_A-Za-z0-9]{1,64}$/;
/** What can stand in a header behind "Bearer ". */
const TOKEN = /^[!-~]{1,1000}$/;
const CONTROL = /\p{Cc}/u;
const LONGEST_SIGN_IN = 1000;

const WRONG = {
  noServer: 'is missing. Enter the address of your ntfy server, such as https://ntfy.example.org',
  server:
    'has to be the address of an ntfy server with nothing after it, such as https://ntfy.example.org',
  http: 'has to begin with https. An address with http works only if whoever runs Unlisted allows it',
  noTopic: 'has to be entered again, because the one before is not taken along to another address',
  topic: 'can have only letters from a to z, digits, - and _, and at most 64 of them',
  token: 'can have only visible characters without spaces, and at most 1000 of them',
  tokenToo: 'is not needed beside a username and a password. Enter one or the other',
  username: 'is needed with a password, and cannot have a colon in it',
  password: 'is needed with a username',
} as const;

/** What the app fills in for a new channel. */
interface MadeUp {
  readonly server: string | undefined;
  readonly topic: () => Secret;
}

/** Spaces around a field count as a slip, except around a password. An empty field is one that is missing. */
export function prepare(
  typed: TypedFields,
  madeUp: MadeUp | undefined,
  isUsable: (server: string) => boolean,
): PreparedChannel {
  const problems: { field: string; message: string }[] = [];
  const wrong = (field: string, why: keyof typeof WRONG): void => {
    problems.push({ field, message: WRONG[why] });
  };
  const given = (field: string): string | undefined => unlessEmpty(typed[field]?.trim());

  const typedServer = given('server') ?? madeUp?.server;
  const server = typedServer === undefined ? undefined : readServerAddress(typedServer);
  if (typedServer === undefined) wrong('server', 'noServer');
  else if (server === undefined) wrong('server', 'server');
  else if (!isUsable(server)) wrong('server', 'http');

  const typedTopic = given('topic');
  if (typedTopic === undefined && madeUp === undefined) wrong('topic', 'noTopic');
  if (typedTopic !== undefined && !TOPIC.test(typedTopic)) wrong('topic', 'topic');

  const signIn = readSignIn({
    token: given('token'),
    username: given('username'),
    password: unlessEmpty(typed['password']),
  });
  if ('wrong' in signIn) wrong(...signIn.wrong);
  if (problems.length > 0 || 'wrong' in signIn || server === undefined) {
    return { ok: false, problems };
  }
  const made = typedTopic === undefined ? madeUp?.topic() : undefined;
  const topic = typedTopic ?? made?.reveal() ?? '';
  return {
    ok: true,
    settings: { server },
    secret: toSealed(server, topic, signIn.with),
    made: made === undefined ? {} : { topic: made },
  };
}

type ReadSignIn =
  | { readonly with: SignIn | undefined }
  | { readonly wrong: readonly [field: string, why: keyof typeof WRONG] };

function readSignIn({
  token,
  username,
  password,
}: Readonly<Record<'token' | 'username' | 'password', string | undefined>>): ReadSignIn {
  if (token !== undefined) {
    if (username !== undefined || password !== undefined) return { wrong: ['token', 'tokenToo'] };
    return TOKEN.test(token) ? { with: { token } } : { wrong: ['token', 'token'] };
  }
  if (username === undefined && password === undefined) return { with: undefined };
  if (username === undefined || username.includes(':') || !isPlain(username)) {
    return { wrong: ['username', 'username'] };
  }
  if (password === undefined || !isPlain(password)) return { wrong: ['password', 'password'] };
  return { with: { username, password } };
}

const unlessEmpty = (text: string | undefined): string | undefined =>
  text === '' ? undefined : text;
const isPlain = (text: string): boolean => text.length <= LONGEST_SIGN_IN && !CONTROL.test(text);
