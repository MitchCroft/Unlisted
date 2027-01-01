import {
  Secret,
  ServiceSignInError,
  type ExternalIdentity,
  type FinishedLogin,
  type ServiceAnswer,
  type ServiceAuthProvider,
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

  private logins = 0;
  private signOuts = 0;
  private readonly open = new Map<string, number>();
  private readonly signedIn = new Map<
    string,
    { readonly login: number; readonly who: ExternalIdentity }
  >();

  startLogin(): Promise<StartedLogin> {
    this.logins += 1;
    const login = new Secret(`login-${String(this.logins)}`);
    this.open.set(login.reveal(), this.logins);
    const redirectUrl = `${SERVICE}authorize?number=${String(this.logins)}`;
    return Promise.resolve({ redirectUrl, login });
  }

  /** The service is always there. */
  check(): Promise<void> {
    return Promise.resolve();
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
          : this.failsWith;
    if (problem !== undefined || ended === undefined) {
      return Promise.reject(new ServiceSignInError(problem ?? 'another-login'));
    }
    return Promise.resolve({ who: ended.who, proof: new Secret(`proof-${String(began)}`) });
  }

  /** With the proof in it, so that a test can see which one came. */
  signOutAddress(proof: Secret | undefined): Promise<ServiceSignOutAddress | undefined> {
    this.signOuts += 1;
    const sentBackWith = proof && `sign-out-${String(this.signOuts)}`;
    const query = proof ? `?proof=${proof.reveal()}&state=${String(sentBackWith)}` : '';
    return Promise.resolve({ redirectUrl: `${SERVICE}sign-out${query}`, sentBackWith });
  }
}
