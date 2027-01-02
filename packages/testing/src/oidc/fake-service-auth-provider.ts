import {
  Secret,
  ServiceSignInError,
  type AskedAgain,
  type ExternalIdentity,
  type FinishedLogin,
  type ServiceAnswer,
  type ServiceAuthProvider,
  type ServiceSaysOfItself,
  type ServiceSignInProblem,
  type ServiceSignOutAddress,
  type StartedLogin,
} from '@unlisted/core';

/** The address of the made-up service. */
export const SERVICE = 'https://sign-in.example.org/';

/**
 * A sign-in service and the app's way to ask it, in one. For tests of what comes after a login, such as
 * which account somebody gets. `FakeOidcService` is for tests of the login itself.
 */
export class FakeServiceAuthProvider implements ServiceAuthProvider {
  readonly kind = 'service';
  /** Who signs in next. */
  person: ExternalIdentity = {
    issuer: SERVICE,
    subject: 'person-7',
    email: 'ada@example.org',
    emailVerified: true,
    displayName: 'Ada Example',
    groups: undefined,
  };
  /** Each login fails with this from now on, when it ends. */
  failsWith: ServiceSignInProblem | undefined;
  /** Whether those who sign in next get one. Each works once, and then the next one takes its place. */
  givesRefreshTokens = true;
  /** Whether its proof has nothing in it about a person. Only then does a login give it. */
  givesProof = true;
  /** How long before its answer those who sign in next have done so. Undefined when it does not say. */
  signedInAgoMs: FinishedLogin['signedInAgoMs'] = 0;
  /** It refuses every login that asks for a refresh token. */
  refusesRefresh = false;
  /** Each question about somebody who is signed in fails with this from now on. */
  asksFailWith: ServiceSignInProblem | undefined;
  /** What can be used of the answers, which come with a new refresh token all the same. */
  answersFailWith: ServiceSignInProblem | undefined;
  /** What it was asked about somebody who is signed in, in order. */
  readonly askedWith: string[] = [];
  /** Answers only when this is over. */
  waitsFor: Promise<void> = Promise.resolve();

  private logins = 0;
  private refreshes = 0;
  /** With who it is, by what it has given out and not taken back. */
  private readonly refreshTokens = new Map<string, string>();
  private readonly withoutRefresh = new Set<number>();
  private signOuts = 0;
  private readonly open = new Map<string, number>();
  private readonly signedIn = new Map<
    string,
    { readonly login: number; readonly who: ExternalIdentity }
  >();

  startLogin({ withoutRefresh = false } = {}): Promise<StartedLogin> {
    this.logins += 1;
    if (withoutRefresh) this.withoutRefresh.add(this.logins);
    const login = new Secret(`login-${String(this.logins)}`);
    this.open.set(login.reveal(), this.logins);
    const redirectUrl = `${SERVICE}authorize?number=${String(this.logins)}`;
    return Promise.resolve({ redirectUrl, login });
  }

  /** The service is always there. */
  check(): Promise<ServiceSaysOfItself> {
    return Promise.resolve({ givesRefreshTokens: this.givesRefreshTokens });
  }

  /** It knows none of those any more that it has given out. */
  takeBackRefreshTokens(): void {
    this.refreshTokens.clear();
  }

  async askAgain(refreshToken: Secret, subject: string): Promise<AskedAgain> {
    const given = refreshToken.reveal();
    this.askedWith.push(given);
    await this.waitsFor;
    if (this.asksFailWith !== undefined) throw new ServiceSignInError(this.asksFailWith);
    if (this.refreshTokens.get(given) !== subject) throw new ServiceSignInError('refresh-refused');
    this.refreshTokens.delete(given);
    const next = this.newRefreshToken(subject);
    if (this.answersFailWith !== undefined) {
      return { refreshToken: next, who: new ServiceSignInError(this.answersFailWith) };
    }
    const isSame = this.person.subject === subject;
    return {
      refreshToken: next,
      who: isSame ? this.person : new ServiceSignInError('another-person'),
    };
  }

  private newRefreshToken(subject: string): Secret {
    this.refreshes += 1;
    const token = `refresh-${String(this.refreshes)}`;
    this.refreshTokens.set(token, subject);
    return new Secret(token);
  }

  /** What the browser does. */
  visit(redirectUrl: string): Readonly<Record<string, string>> {
    const login = Number(new URL(redirectUrl).searchParams.get('number'));
    const code = `code-${String(login)}`;
    this.signedIn.set(code, { login, who: this.person });
    return { code };
  }

  completeLogin({ login, returned }: ServiceAnswer): Promise<FinishedLogin> {
    const began = login && this.open.get(login.reveal());
    if (login !== undefined) this.open.delete(login.reveal());
    const ended = this.signedIn.get(returned['code'] ?? '');
    const problem =
      began === undefined
        ? 'login-unknown'
        : ended?.login !== began
          ? 'another-login'
          : this.refusesRefresh && !this.withoutRefresh.has(began)
            ? 'refresh-not-given'
            : this.failsWith;
    if (problem !== undefined || ended === undefined) {
      return Promise.reject(new ServiceSignInError(problem ?? 'another-login'));
    }
    const { who, login: number } = ended;
    const isGiven = this.givesRefreshTokens && !this.withoutRefresh.has(number);
    const refreshToken = isGiven ? this.newRefreshToken(who.subject) : undefined;
    const proof = this.givesProof ? new Secret(`proof-${String(number)}`) : undefined;
    return Promise.resolve({ who, proof, refreshToken, signedInAgoMs: this.signedInAgoMs });
  }

  /** With the proof in it, so that a test can see which one came. */
  signOutAddress(proof: Secret | undefined): Promise<ServiceSignOutAddress | undefined> {
    this.signOuts += 1;
    const sentBackWith = proof && `sign-out-${String(this.signOuts)}`;
    const query = proof ? `?proof=${proof.reveal()}&state=${String(sentBackWith)}` : '';
    return Promise.resolve({ redirectUrl: `${SERVICE}sign-out${query}`, sentBackWith });
  }
}
