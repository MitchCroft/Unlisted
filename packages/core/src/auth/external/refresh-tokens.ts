import { Secret } from '../../credentials/secret.js';
import type { SecretBox } from '../../ports/secret-box.js';
import type { NewSession } from '../../ports/session-repository.js';

/** What the app asks the service with about somebody, and about whom. */
export interface OpenedRefreshToken {
  readonly token: Secret;
  readonly subject: string;
}

type OfSession = Pick<NewSession, 'accountId' | 'tokenHash'>;

/**
 * Refresh tokens as they are stored: sealed for one session of one account. So whoever can write into the
 * database, but does not have `SECRET_KEY`, cannot put the one of somebody else into their own session.
 *
 * Which service gave it, and about whom, is sealed with it. So it never goes to another service, whatever is
 * set later, and nobody can have the app ask about another person with it.
 */
export class RefreshTokens {
  constructor(
    private readonly box: SecretBox,
    /** The service in the settings. */
    private readonly issuer: string,
  ) {}

  seal({ token, subject }: OpenedRefreshToken, session: OfSession): string {
    return this.box.seal(
      JSON.stringify([this.issuer, subject, token.reveal()]),
      contextOf(session),
    );
  }

  /**
   * Undefined when it is from another service. Throws `SecretUnreadableError` when it was sealed with another
   * key or for another session.
   */
  open(sealed: string, session: OfSession): OpenedRefreshToken | undefined {
    const opened = this.box.open(sealed, contextOf(session));
    const [issuer, subject, token] = JSON.parse(opened) as readonly [string, string, string];
    return issuer === this.issuer ? { subject, token: new Secret(token) } : undefined;
  }
}

const contextOf = ({ accountId, tokenHash }: OfSession) =>
  ({ kind: 'service-session', accountId, tokenHash }) as const;
