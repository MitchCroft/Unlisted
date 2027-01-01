import { inspect } from 'node:util';
import type { Secret } from '@unlisted/core';
import { allOf, refusalOf } from '@unlisted/testing/service-sign-in-contract';
import { afterEach, describe, expect, it } from 'vitest';
import { setUp, type Setup } from './sign-in-setup.test-helper.js';

let its: Setup;
/** With a service that keeps what it knows about people out of its proof, as the guide says. */
const start = async (...options: Parameters<typeof setUp>): Promise<Setup> => {
  its = await setUp(...options);
  its.service.hasDetailsInProof = false;
  return its;
};
afterEach(() => its.service.stop());
const proofOfLogin = async (): Promise<Secret> => {
  const { proof } = await its.provider.completeLogin(await its.begin());
  if (proof === undefined) throw new Error('There is no proof');
  return proof;
};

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

  it('is asked for each time, so nobody is sent to a service that has gone since', async () => {
    const { service, provider } = await start();
    const proof = await proofOfLogin();
    const asked = service.asked.length;
    await provider.signOutAddress(proof);
    await provider.signOutAddress(proof);
    const description = '/.well-known/openid-configuration';
    expect(service.asked.slice(asked)).toEqual([description, description]);
    await service.stop();
    expect((await refusalOf(provider.signOutAddress(proof))).problem).toBe('not-reached');
  });

  it('takes nothing from others when the service has no answer for it', async () => {
    const { service, provider } = await start();
    const proof = await proofOfLogin();
    service.hangsAt('/.well-known/openid-configuration');
    const isAsked = service.isAsked('/.well-known/openid-configuration');
    const refused = refusalOf(provider.signOutAddress(proof));
    await isAsked;
    // What the service said before is still known to a login that begins now.
    await provider.startLogin();
    await its.timers.advance(10_000);
    expect((await refused).problem).toBe('no-answer');
  });

  it('learns from it what everybody else uses then', async () => {
    const { service, provider, begin } = await start();
    const proof = await proofOfLogin();
    service.metadata = { authorization_endpoint: `${service.addressOf('/authorize')}?brand=home` };
    await provider.signOutAddress(proof);
    const asked = service.asked.length;
    await begin();
    expect((await provider.startLogin()).redirectUrl).toContain('brand=home');
    expect(service.asked).toHaveLength(asked);
  });

  it('leaves nothing of it in the object itself', async () => {
    const { provider } = await start();
    const proof = await proofOfLogin();
    const { sentBackWith = '' } = (await provider.signOutAddress(proof)) ?? {};
    const all = inspect(provider, { depth: Infinity, showHidden: true });
    for (const secret of [proof.reveal(), sentBackWith]) expect(all).not.toContain(secret);
  });
});

describe('[oidc-sign-out] the proof for it', () => {
  it.each<[string, (service: Setup['service']) => void]>([
    ['the name and the address', (service) => (service.hasDetailsInProof = true)],
    ['the groups', (service) => (service.idToken = { groups: ['staff'] })],
    ['a field that nobody knows', (service) => (service.idToken = { ak_new: 'x' })],
    ['an address as the id', (service) => (service.idToken = { sub: 'ada@example.org' })],
    ['a user name as the id', (service) => (service.idToken = { sub: 'ada' })],
  ])('does not leave the login when it has %s in it', async (_what, change) => {
    const { service, provider, begin } = await start();
    change(service);
    service.userInfo = { email: 'ada@example.org' };
    const { proof, who } = await provider.completeLogin(await begin());
    expect(proof).toBeUndefined();
    // Signing in works all the same.
    expect(who.email).toBe('ada@example.org');
  });

  it('is there when the service says the rest only to the app', async () => {
    const { provider, begin } = await start({ settings: { claims: { groups: 'groups' } } });
    its.service.person = { ...its.service.person, groups: ['staff'] };
    const { proof, who } = await provider.completeLogin(await begin());
    expect(proof).toBeDefined();
    expect(who).toMatchObject({
      ...{ email: 'ada@example.org', displayName: 'Ada Example', groups: ['staff'] },
      subject: expect.stringMatching(/^[\da-f]{64}$/) as unknown,
    });
  });
});
