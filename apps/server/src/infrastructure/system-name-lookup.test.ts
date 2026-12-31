import { describe, expect, it } from 'vitest';
import { FakeNameLookup } from '@unlisted/testing';
import { SystemNameLookup } from './system-name-lookup.js';

const failing = (code: string) => () => Promise.reject(Object.assign(new Error('x'), { code }));

describe('[outbound-urls] looking up the name of a machine', () => {
  // Every system has this one in its own list, so no name server is asked.
  it('gives the addresses that this system has for it', async () => {
    const found = await new SystemNameLookup().addressesOf('localhost');
    expect(found.length).toBeGreaterThan(0);
    for (const address of found) expect(address).toMatch(/^(127\.0\.0\.1|::1)$/);
  });

  it('keeps every address, in the order of the system', async () => {
    const all = ['2001:db8::7', '192.0.2.7', '2001:db8::1'];
    const names = new SystemNameLookup(() => Promise.resolve(all.map((address) => ({ address }))));
    expect(await names.addressesOf('mail.example.org')).toEqual(all);
  });

  it.each([
    ['the fake', new FakeNameLookup()],
    ['the system', new SystemNameLookup(failing('ENOTFOUND'))],
  ])('gives none for a name that nobody knows, as %s does', async (_, names) => {
    expect(await names.addressesOf('nobody.example.org')).toEqual([]);
  });

  it('fails when nobody can tell', async () => {
    const names = new SystemNameLookup(failing('EAI_AGAIN'));
    await expect(names.addressesOf('mail.example.org')).rejects.toMatchObject({
      code: 'EAI_AGAIN',
    });
  });
});
