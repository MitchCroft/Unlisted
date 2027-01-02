import { Secret } from '@unlisted/core';

/** What signs in at the server. */
export type SignIn =
  { readonly token: string } | { readonly username: string; readonly password: string };

/** What the sealed text of a channel says. */
export interface Sealed {
  /** The server that the rest was entered for. */
  readonly server: string;
  readonly topic: string;
  /** The header that signs in. Undefined for a server that lets everybody send. */
  readonly authorization: string | undefined;
}

export const toSealed = (server: string, topic: string, signIn: SignIn | undefined): Secret =>
  new Secret(JSON.stringify({ server, topic, ...signIn }));

/** Undefined for a text that the app cannot have written. Nothing says what was in it. */
export function readSealed(secret: Secret | undefined): Sealed | undefined {
  const fields = fieldsIn(secret?.reveal() ?? '');
  const { server, topic, token, username, password } = fields;
  if (typeof server !== 'string' || typeof topic !== 'string') return undefined;
  if (typeof token === 'string') return { server, topic, authorization: `Bearer ${token}` };
  if (typeof username === 'string' && typeof password === 'string') {
    const both = Buffer.from(`${username}:${password}`).toString('base64');
    return { server, topic, authorization: `Basic ${both}` };
  }
  const isOpen = [token, username, password].every((field) => field === undefined);
  return isOpen ? { server, topic, authorization: undefined } : undefined;
}

function fieldsIn(text: string): Readonly<Partial<Record<keyof Sealed | SignInField, unknown>>> {
  try {
    const fields: unknown = JSON.parse(text);
    return typeof fields === 'object' && fields !== null ? fields : {};
  } catch {
    // The error repeats a part of the text.
    return {};
  }
}
type SignInField = 'token' | 'username' | 'password';
