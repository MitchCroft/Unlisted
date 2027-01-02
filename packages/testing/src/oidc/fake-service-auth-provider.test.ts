import { FakeServiceAuthProvider } from './fake-service-auth-provider.js';
import { describeServiceSignInContract } from './service-sign-in-contract.js';

describeServiceSignInContract('FakeServiceAuthProvider', () => {
  const provider = new FakeServiceAuthProvider();
  provider.givesProof = false;
  return Promise.resolve({
    provider,
    issuer: provider.person.issuer,
    signsIn: (person) => {
      provider.person = person;
    },
    visit: (redirectUrl) => Promise.resolve(provider.visit(redirectUrl)),
    keepDetailsOutOfProof: () => {
      provider.givesProof = true;
    },
    refuse: () => {
      provider.failsWith = 'denied';
    },
    takeBackRefreshTokens: () => {
      provider.takeBackRefreshTokens();
    },
    refuseRefresh: () => {
      provider.refusesRefresh = true;
    },
    disappear: () => {
      provider.failsWith = 'not-reached';
      provider.asksFailWith = 'not-reached';
      return Promise.resolve();
    },
    secrets: () => [],
    close: () => Promise.resolve(),
  });
});
