import { describe, expect, it } from 'vitest';
import { FakeAccessRepository } from '@unlisted/testing';
import { asAccountId, asPersonId } from '../ids.js';
import { AccessService, type Actor } from './authorise.js';

const alice: Actor = { accountId: asAccountId('alice'), role: 'user' };
const bob: Actor = { accountId: asAccountId('bob'), role: 'user' };
const admin: Actor = { accountId: asAccountId('admin'), role: 'admin' };
const person = asPersonId('person-1');

function service(): { access: AccessService; repo: FakeAccessRepository } {
  const repo = new FakeAccessRepository().addPerson(person, alice.accountId);
  return { access: new AccessService(repo), repo };
}

describe('[isolation-rule-2] AccessService.authorise', () => {
  it('allows the owner to view and manage', async () => {
    const { access } = service();
    expect(await access.authorise(alice, person, 'manage')).toEqual({
      allowed: true,
      via: 'owner',
    });
    expect(await access.authorise(alice, person, 'view')).toEqual({ allowed: true, via: 'owner' });
  });

  it('refuses another account that has no grant', async () => {
    const { access } = service();
    expect(await access.authorise(bob, person, 'view')).toEqual({
      allowed: false,
      reason: 'no_access',
    });
  });

  it('does not give admins automatic access to other people', async () => {
    const { access } = service();
    expect(await access.authorise(admin, person, 'view')).toEqual({
      allowed: false,
      reason: 'no_access',
    });
  });

  it('lets a view delegate view but not manage', async () => {
    const { access, repo } = service();
    repo.grant(person, bob.accountId, 'view');
    expect(await access.authorise(bob, person, 'view')).toEqual({ allowed: true, via: 'grant' });
    expect(await access.authorise(bob, person, 'manage')).toEqual({
      allowed: false,
      reason: 'insufficient_right',
    });
  });

  it('lets a manage delegate view and manage', async () => {
    const { access, repo } = service();
    repo.grant(person, bob.accountId, 'manage');
    expect(await access.authorise(bob, person, 'manage')).toEqual({ allowed: true, via: 'grant' });
  });

  it('reports an unknown person without revealing anything else', async () => {
    const { access } = service();
    expect(await access.authorise(alice, asPersonId('missing'), 'view')).toEqual({
      allowed: false,
      reason: 'no_such_person',
    });
  });
});
