import { describeServiceSignInContract } from '@unlisted/testing/service-sign-in-contract';
import { setUp } from './sign-in-setup.test-helper.js';

describeServiceSignInContract('OidcSignIn', async () => {
  const { service, provider, tokens } = await setUp({ settings: { claims: { groups: 'groups' } } });
  service.metadata = { authorization_response_iss_parameter_supported: true };
  return {
    provider,
    issuer: service.issuer,
    signsIn: ({ subject, email, emailVerified, displayName, groups }) => {
      service.person = {
        sub: subject,
        email,
        email_verified: emailVerified,
        name: displayName,
        groups,
      };
    },
    visit: (redirectUrl) => Promise.resolve(service.visit(redirectUrl)),
    keepDetailsOutOfProof: () => {
      service.hasDetailsInProof = false;
    },
    refuse: () => {
      service.refusesWith = 'access_denied';
    },
    takeBackRefreshTokens: () => {
      service.takeBackRefreshTokens();
    },
    refuseRefresh: () => {
      service.refusesOfflineAccess = true;
    },
    disappear: () => service.stop(),
    // The address of the service is in the return address too, and everybody may know it.
    secrets: () => [...service.secrets, service.clientSecret, ...tokens.map((one) => one.reveal())],
    close: () => service.stop(),
  };
});
