import { inspect } from 'node:util';
import { allOf, refusalOf } from '@unlisted/testing/service-sign-in-contract';
import { afterEach, describe, expect, it } from 'vitest';
import { setUp, type Setup } from './sign-in-setup.test-helper.js';

let its: Setup;
const start = async (...options: Parameters<typeof setUp>): Promise<Setup> => {
  its = await setUp(...options);
  return its;
};
afterEach(() => its.service.stop());
const proofOfLogin = async () => (await its.provider.completeLogin(await its.begin())).proof;

describe('[oidc-sign-out] where a browser signs out at the service', () => {
  it('is its address for that, with the proof and a way back', async () => {
    const { service, provider } = await start();
    const proof = await proofOfLogin();
    const address = await provider.signOutAddress(proof);
    const { redirectUrl = '', sentBackWith } = address ?? {};
    const asked = new URL(redirectUrl);
    expect(`${asked.origin}${asked.pathname}`).toBe(service.addressOf('/end-session'));
    expect(Object.fromEntries(asked.searchParams)).toEqual({
      client_id: service.clientId,
      id_token_hint: proof.reveal(),
      post_logout_redirect_uri: service.signedOutUri,
      state: sentBackWith,
    });
    expect(service.signOut(redirectUrl)).toBe(
      `${service.signedOutUri}?state=${String(sentBackWith)}`,
    );
  });

  it('asks for no way back without the proof, because a service can refuse it all then', async () => {
    const { service, provider } = await start();
    const { redirectUrl = '', sentBackWith } = (await provider.signOutAddress(undefined)) ?? {};
    expect(sentBackWith).toBeUndefined();
    expect(Object.fromEntries(new URL(redirectUrl).searchParams)).toEqual({
      client_id: service.clientId,
    });
    expect(service.signOut(redirectUrl)).toBeUndefined();
  });

  it('is nowhere when the service names none', async () => {
    const { service, provider } = await start();
    service.metadata = { end_session_endpoint: undefined };
    expect(await provider.signOutAddress(await proofOfLogin())).toBeUndefined();
  });

  it('keeps the query that the address has already', async () => {
    const { service, provider } = await start();
    service.metadata = { end_session_endpoint: `${service.addressOf('/end-session')}?brand=home` };
    const { redirectUrl = '' } = (await provider.signOutAddress(undefined)) ?? {};
    expect(new URL(redirectUrl).searchParams.get('brand')).toBe('home');
  });

  it.each([
    ['is no address', 'sign-out'],
    ['is a script', 'javascript:alert(1)'],
    ['is a file', 'data:text/html,x'],
    ['is a number', 7],
    ['is empty', ''],
    ['is nothing', null],
  ])('is refused when the one that the service names %s', async (_what, named) => {
    const { service, provider } = await start();
    service.metadata = { end_session_endpoint: named };
    const proof = await proofOfLogin();
    const refused = await refusalOf(provider.signOutAddress(proof));
    expect(refused.problem).toBe('answer-unusable');
    expect(allOf(refused)).not.toContain(proof.reveal());
  });

  it('is known without another question for an hour, also when the service is gone', async () => {
    const { service, provider, timers } = await start();
    const proof = await proofOfLogin();
    await service.stop();
    expect(await provider.signOutAddress(proof)).toBeDefined();
    await timers.advance(60 * 60_000);
    expect((await refusalOf(provider.signOutAddress(proof))).problem).toBe('not-reached');
  });

  it('leaves nothing of it in the object itself', async () => {
    const { provider } = await start();
    const proof = await proofOfLogin();
    const { sentBackWith = '' } = (await provider.signOutAddress(proof)) ?? {};
    const all = inspect(provider, { depth: Infinity, showHidden: true });
    for (const secret of [proof.reveal(), sentBackWith]) expect(all).not.toContain(secret);
  });
});
