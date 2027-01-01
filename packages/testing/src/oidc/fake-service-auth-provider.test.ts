import { FakeServiceAuthProvider } from './fake-service-auth-provider.js';
import { describeServiceSignInContract } from './service-sign-in-contract.js';

describeServiceSignInContract('FakeServiceAuthProvider', () => {
  const provider = new FakeServiceAuthProvider();
  return Promise.resolve({
    provider,
    issuer: provider.person.issuer,
    signsIn: (person) => {
      provider.person = person;
    },
    visit: (redirectUrl) => Promise.resolve(provider.visit(redirectUrl)),
    refuse: () => {
      provider.failsWith = 'denied';
    },
    disappear: () => {
      provider.failsWith = 'not-reached';
      return Promise.resolve();
    },
    secrets: () => [],
    close: () => Promise.resolve(),
  });
});
