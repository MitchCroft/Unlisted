import type { IncomingHttpHeaders } from 'node:http';
import { Secret, type Sessions, type TokenGenerator } from '@unlisted/core';
import type { ActorSource, Asker } from '../http/access/access-gate.js';
import type { SignInCookies } from './sign-in-cookies.js';

export interface SessionActorSourceParts {
  readonly cookies: SignInCookies;
  readonly sessions: Pick<Sessions, 'find' | 'look'>;
  readonly tokens: Pick<TokenGenerator, 'hashOf'>;
}

/** Says who asks by the session in the cookie. This is all that a session is used for over HTTP. */
export class SessionActorSource implements ActorSource {
  constructor(private readonly parts: SessionActorSourceParts) {}

  async actorFor(
    request: { readonly headers: IncomingHttpHeaders },
    { asItIs }: { readonly asItIs: boolean },
  ): Promise<Asker | undefined> {
    const { cookies, sessions } = this.parts;
    const token = cookies.sessionOf(request);
    const signedIn = token && (await (asItIs ? sessions.look(token) : sessions.find(token)));
    if (token === undefined || signedIn === undefined) return undefined;
    const { accountId, role } = signedIn;
    return { accountId, role, pageToken: this.pageTokenOf(token) };
  }

  /**
   * The token against forged requests of a session. It is worked out and not stored. The pages of the app may
   * know it, so it must not give the session's token away, and neither must what is stored give this one.
   */
  pageTokenOf(token: Secret): string {
    return this.parts.tokens.hashOf(new Secret(`csrf ${token.reveal()}`));
  }
}
