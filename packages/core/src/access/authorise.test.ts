import { describe, expect, it } from 'vitest';
import { FakeAccessRepository } from '@unlisted/testing';
import { asAccountId, asPersonId, type AccountId, type PersonId } from '../ids.js';
import type { AccessRepository, PersonRight } from '../ports/access-repository.js';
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
    expect(await access.authorise(bob, person, 'view')).toEqual({ allowed: true, via: 'grant' });
    expect(await access.authorise(bob, person, 'manage')).toEqual({ allowed: true, via: 'grant' });
  });

  it('reports an unknown person without revealing anything else', async () => {
    const { access } = service();
    expect(await access.authorise(alice, asPersonId('missing'), 'view')).toEqual({
      allowed: false,
      reason: 'no_such_person',
    });
  });

  it('refuses a missing person even if a grant for it was left behind', async () => {
    const { access, repo } = service();
    const missing = asPersonId('missing');
    repo.grant(missing, bob.accountId, 'manage');
    expect(await access.authorise(bob, missing, 'view')).toEqual({
      allowed: false,
      reason: 'no_such_person',
    });
  });

  it('does not reduce the rights of an owner who also has a view grant', async () => {
    const { access, repo } = service();
    repo.grant(person, alice.accountId, 'view');
    expect(await access.authorise(alice, person, 'manage')).toEqual({
      allowed: true,
      via: 'owner',
    });
  });
});

/** Not one of the rights that the app knows, whatever the types promise about a stored one. */
const UNKNOWN_RIGHTS: readonly (readonly [string, unknown])[] = [
  ['another word', 'owner'],
  ['other capitals', 'Manage'],
  ['a space behind it', 'manage '],
  ['no text', ''],
  ['the name of something that every object has', 'constructor'],
  ['a number', 1],
  ['bytes', Uint8Array.of(109)],
  ['a list', ['manage']],
  ['null', null],
];

describe('[isolation-rule-2] AccessService.authorise with a right that the app does not know', () => {
  it.each(UNKNOWN_RIGHTS)(
    'allows neither looking nor changing, as for a stranger: %s',
    async (_what, right) => {
      const { access, repo } = service();
      repo.grant(person, bob.accountId, right as PersonRight);
      const refused = { allowed: false, reason: 'no_access' };
      expect(await access.authorise(bob, person, 'view')).toEqual(refused);
      expect(await access.authorise(bob, person, 'manage')).toEqual(refused);
    },
  );

  it.each(UNKNOWN_RIGHTS)('takes nothing from the owner: %s', async (_what, right) => {
    const { access, repo } = service();
    repo.grant(person, alice.accountId, right as PersonRight);
    expect(await access.authorise(alice, person, 'manage')).toEqual({
      allowed: true,
      via: 'owner',
    });
  });

  it('is not given to somebody who may manage, when a caller asks for it', async () => {
    const { access, repo } = service();
    repo.grant(person, bob.accountId, 'manage');
    expect(await access.authorise(bob, person, 'send' as PersonRight)).toEqual({
      allowed: false,
      reason: 'insufficient_right',
    });
  });
});

/** Records which lookups the access check makes, in order. */
class RecordingAccessRepository implements AccessRepository {
  readonly lookups: string[] = [];

  constructor(private readonly inner: AccessRepository) {}

  findOwner(personId: PersonId): Promise<AccountId | undefined> {
    this.lookups.push('findOwner');
    return this.inner.findOwner(personId);
  }

  findGrant(personId: PersonId, accountId: AccountId): Promise<PersonRight | undefined> {
    this.lookups.push('findGrant');
    return this.inner.findGrant(personId, accountId);
  }
}

describe('[isolation-rule-2] AccessService.authorise lookups', () => {
  async function lookupsFor(actor: Actor, personId: PersonId): Promise<readonly string[]> {
    const { repo } = service();
    repo.grant(person, asAccountId('carol'), 'view');
    const recording = new RecordingAccessRepository(repo);
    await new AccessService(recording).authorise(actor, personId, 'manage');
    return recording.lookups;
  }

  it("makes the same lookups for a stranger's person as for a missing one", async () => {
    const strangers = await lookupsFor(bob, person);
    const missing = await lookupsFor(bob, asPersonId('missing'));
    expect(missing).toEqual(strangers);
  });

  it.each([
    ['the owner', alice, person],
    ['a delegate', { accountId: asAccountId('carol'), role: 'user' } satisfies Actor, person],
    ['a stranger', bob, person],
    ['an admin', admin, person],
    ['anyone asking for a missing person', bob, asPersonId('missing')],
  ])('makes both lookups once for %s', async (_who, actor, personId) => {
    expect(await lookupsFor(actor, personId)).toEqual(['findOwner', 'findGrant']);
  });
});

type Lookup = keyof AccessRepository;

/** Answers like the wrapped repository, except that one lookup fails. */
class FailingAccessRepository implements AccessRepository {
  constructor(
    private readonly inner: AccessRepository,
    private readonly failing: Lookup,
    private readonly error: Error,
  ) {}

  async findOwner(personId: PersonId): Promise<AccountId | undefined> {
    if (this.failing === 'findOwner') throw this.error;
    return this.inner.findOwner(personId);
  }

  async findGrant(personId: PersonId, accountId: AccountId): Promise<PersonRight | undefined> {
    if (this.failing === 'findGrant') throw this.error;
    return this.inner.findGrant(personId, accountId);
  }
}

describe('[isolation-rule-2] AccessService.authorise when a lookup fails', () => {
  const carol: Actor = { accountId: asAccountId('carol'), role: 'user' };

  describe.each<Lookup>(['findOwner', 'findGrant'])('%s', (failing) => {
    // Rejecting, rather than deciding, is the refusal: the caller never gets an `allowed` answer,
    // and a broken database is not mistaken for a missing person or a missing grant.
    it.each([
      ['the owner', alice],
      ['a delegate', carol],
      ['a stranger', bob],
    ])('passes the error on instead of deciding for %s', async (_who, actor) => {
      const { repo } = service();
      repo.grant(person, carol.accountId, 'manage');
      const error = new Error('lookup failed');
      const access = new AccessService(new FailingAccessRepository(repo, failing, error));

      await expect(access.authorise(actor, person, 'view')).rejects.toBe(error);
      await expect(access.authorise(actor, person, 'manage')).rejects.toBe(error);
    });
  });
});
