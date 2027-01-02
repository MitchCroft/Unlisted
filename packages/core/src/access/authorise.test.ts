import { describe, expect, it } from 'vitest';
import { FakeAccessRepository } from '@unlisted/testing';
import { describeError } from '../errors/describe-error.js';
import { asAccountId, asPersonId, type AccountId, type PersonId } from '../ids.js';
import type { AccessRepository, PersonGrant, PersonRight } from '../ports/access-repository.js';
import { DatabaseError } from '../ports/database-error.js';
import { UnreadablePersonError } from '../ports/person-repository.js';
import { AccessService, UnreadableAccessError, type Actor } from './authorise.js';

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

describe('[isolation-rule-2] AccessService.authorise for taking back a consent', () => {
  const taking = 'take-back-consent';
  const insufficient = { allowed: false, reason: 'insufficient_right' };

  it('allows the owner, also one who was given a right as well', async () => {
    const { access, repo } = service();
    expect(await access.authorise(alice, person, taking)).toEqual({ allowed: true, via: 'owner' });
    repo.grant(person, alice.accountId, 'view');
    expect(await access.authorise(alice, person, taking)).toEqual({ allowed: true, via: 'owner' });
  });

  it.each(['view', 'manage'] as const)(
    'allows a helper with %s only when it was given to them besides',
    async (right) => {
      const { access, repo } = service();
      repo.grant(person, bob.accountId, right);
      expect(await access.authorise(bob, person, taking)).toEqual(insufficient);
      repo.grant(person, bob.accountId, right, [taking]);
      expect(await access.authorise(bob, person, taking)).toEqual({ allowed: true, via: 'grant' });
      repo.grant(person, bob.accountId, right);
      expect(await access.authorise(bob, person, taking)).toEqual(insufficient);
    },
  );

  it('adds nothing to what the right of the helper allows', async () => {
    const { access, repo } = service();
    repo.grant(person, bob.accountId, 'view', [taking]);
    expect(await access.authorise(bob, person, 'view')).toEqual({ allowed: true, via: 'grant' });
    expect(await access.authorise(bob, person, 'manage')).toEqual(insufficient);
  });

  it('refuses a stranger and an admin, also when another helper or person has it', async () => {
    const { access, repo } = service();
    const other = asPersonId('person-2');
    repo.addPerson(other, alice.accountId);
    repo.grant(person, asAccountId('carol'), 'manage', [taking]);
    repo.grant(other, bob.accountId, 'manage', [taking]);
    for (const who of [bob, admin]) {
      const refused = { allowed: false, reason: 'no_access' };
      expect(await access.authorise(who, person, taking)).toEqual(refused);
    }
    repo.grant(person, bob.accountId, 'manage');
    expect(await access.authorise(bob, person, taking)).toEqual(insufficient);
  });

  it.each(UNKNOWN_RIGHTS)(
    'allows nothing at all together with a right that the app does not know: %s',
    async (_what, right) => {
      const { access, repo } = service();
      repo.grant(person, bob.accountId, right as PersonRight, [taking]);
      const refused = { allowed: false, reason: 'no_access' };
      for (const required of [taking, 'view', 'manage'] as const) {
        expect(await access.authorise(bob, person, required)).toEqual(refused);
      }
    },
  );

  it.each([
    ['another word', 'stop'],
    ['other capitals', 'Take-Back-Consent'],
    ['a space behind it', 'take-back-consent '],
    ['no text', ''],
    ['the name of something that every object has', 'constructor'],
    ['a list', [taking]],
    ['yes', true],
  ])('is not given by a permission that the app does not know: %s', async (_what, stored) => {
    const { access, repo } = service();
    repo.grant(person, bob.accountId, 'manage', [stored as string]);
    expect(await access.authorise(bob, person, taking)).toEqual(insufficient);
  });

  it('is the only thing that a permission can give, whatever is stored as one', async () => {
    const { access, repo } = service();
    repo.grant(person, bob.accountId, 'view', ['manage', 'send', 'view']);
    expect(await access.authorise(bob, person, 'manage')).toEqual(insufficient);
    // Not even when a caller asks for just that name.
    expect(await access.authorise(bob, person, 'send' as PersonRight)).toEqual(insufficient);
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

  findGrant(personId: PersonId, accountId: AccountId): Promise<PersonGrant | undefined> {
    this.lookups.push('findGrant');
    return this.inner.findGrant(personId, accountId);
  }

  isActive(accountId: AccountId): Promise<boolean> {
    this.lookups.push('isActive');
    return this.inner.isActive(accountId);
  }
}

const ALL_LOOKUPS = ['findOwner', 'findGrant', 'isActive'];

describe('[isolation-rule-2] AccessService.authorise lookups', () => {
  async function lookupsFor(
    actor: Actor,
    personId: PersonId,
    required: Parameters<AccessService['authorise']>[2] = 'manage',
  ): Promise<readonly string[]> {
    const { repo } = service();
    repo.grant(person, asAccountId('carol'), 'view');
    for (const who of ['disabled', 'gone']) repo.setActive(asAccountId(who), false);
    const recording = new RecordingAccessRepository(repo);
    await new AccessService(recording).authorise(actor, personId, required);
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
    ['a disabled account', { accountId: asAccountId('disabled'), role: 'user' }, person],
    ['an account that is gone', { accountId: asAccountId('gone'), role: 'user' }, person],
  ] satisfies [string, Actor, PersonId][])(
    'makes all lookups once for %s',
    async (_who, actor, personId) => {
      for (const required of ['manage', 'take-back-consent'] as const) {
        expect(await lookupsFor(actor, personId, required)).toEqual(ALL_LOOKUPS);
      }
    },
  );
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

  async findGrant(personId: PersonId, accountId: AccountId): Promise<PersonGrant | undefined> {
    if (this.failing === 'findGrant') throw this.error;
    return this.inner.findGrant(personId, accountId);
  }

  async isActive(accountId: AccountId): Promise<boolean> {
    if (this.failing === 'isActive') throw this.error;
    return this.inner.isActive(accountId);
  }
}

describe('[isolation-rule-2] AccessService.authorise when a lookup fails', () => {
  const carol: Actor = { accountId: asAccountId('carol'), role: 'user' };

  describe.each<Lookup>(['findOwner', 'findGrant', 'isActive'])('%s', (failing) => {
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

describe('[isolation-rule-2] AccessService.authorise when a stored value is damaged', () => {
  const owners = 'person.owner_account_id';
  const rights = 'person_access.rights';
  const damaged = (column: string) => new UnreadablePersonError(person, column);

  /** Alice owns the person, and Bob may view them. */
  function damagedService(failing: Lookup, error: Error) {
    const { repo } = service();
    repo.grant(person, bob.accountId, 'view');
    const failingRepository = new FailingAccessRepository(repo, failing, error);
    const recording = new RecordingAccessRepository(failingRepository);
    const access = new AccessService(recording);
    const ask = async (actor: Actor, required: PersonRight = 'view'): Promise<unknown> => {
      recording.lookups.length = 0;
      try {
        return await access.authorise(actor, person, required);
      } catch (thrown) {
        return thrown;
      }
    };
    return { ask, repo, lookups: recording.lookups };
  }

  const carol: Actor = { accountId: asAccountId('carol'), role: 'user' };

  it.each([
    ['the owner, whom nobody can recognise', 'findOwner', owners, alice],
    ['a stranger', 'findOwner', owners, carol],
    ['an admin', 'findOwner', owners, admin],
    ['a helper whose right is damaged', 'findGrant', rights, bob],
    ['an admin whose right is damaged', 'findGrant', rights, admin],
  ] as const)('says that nobody can tell, for %s', async (_who, failing, column, actor) => {
    const error = damaged(column);
    const { ask, lookups } = damagedService(failing, error);
    for (const required of ['view', 'manage'] as const) {
      const thrown = await ask(actor, required);
      expect(thrown).toBeInstanceOf(UnreadableAccessError);
      expect(describeError(thrown)).toEqual({
        error: 'UnreadableAccessError',
        code: 'UNREADABLE_VALUE',
        column,
      });
      // The same as for a person who does not exist.
      expect(lookups).toEqual(ALL_LOOKUPS);
    }
  });

  it.each([
    ['a helper whose right can be read', 'findOwner', owners, bob],
    ['the owner', 'findGrant', rights, alice],
  ] as const)('passes the damage on for %s', async (_who, failing, column, actor) => {
    const error = damaged(column);
    const { ask, lookups } = damagedService(failing, error);
    for (const required of ['view', 'manage'] as const) {
      expect(await ask(actor, required)).toBe(error);
      expect(lookups).toEqual(ALL_LOOKUPS);
    }
  });

  it.each(UNKNOWN_RIGHTS)(
    'does not take a right that the app does not know for one that can be read: %s',
    async (_what, right) => {
      const { ask, repo } = damagedService('findOwner', damaged(owners));
      repo.grant(person, bob.accountId, right as PersonRight, ['take-back-consent']);
      expect(await ask(bob)).toBeInstanceOf(UnreadableAccessError);
    },
  );

  it('passes on any other failure of the database, whoever asks', async () => {
    class OtherDatabaseError extends DatabaseError {
      readonly place = owners;
      readonly code = 'SQLITE_BUSY';
    }
    for (const failing of ['findOwner', 'findGrant', 'isActive'] as const) {
      const error = new OtherDatabaseError('made up');
      const { ask } = damagedService(failing, error);
      for (const actor of [alice, bob, carol, admin]) expect(await ask(actor)).toBe(error);
    }
  });

  it('passes on that the database does not answer, also when the first answer was damaged', async () => {
    const error = new Error('no answer');
    const repository: AccessRepository = {
      findOwner: () => Promise.reject(damaged(owners)),
      findGrant: () => Promise.reject(error),
      isActive: () => Promise.resolve(true),
    };
    const access = new AccessService(repository);
    for (const actor of [alice, bob, carol, admin]) {
      await expect(access.authorise(actor, person, 'view')).rejects.toBe(error);
    }
  });
});

describe('[isolation-rule-2] AccessService.authorise for an account that is not active', () => {
  const ACTIONS = ['view', 'manage', 'take-back-consent'] as const;
  const refused = { allowed: false, reason: 'no_access' };

  /** Alice owns the person, and Bob may do everything that a helper can. */
  function shared() {
    const { access, repo } = service();
    repo.grant(person, bob.accountId, 'manage', ['take-back-consent']);
    return { access, repo };
  }

  it.each([
    ['the owner', alice, 'owner'],
    ['a helper', bob, 'grant'],
  ] as const)('refuses everything to %s, until it is enabled again', async (_who, actor, via) => {
    const { access, repo } = shared();
    for (const required of ACTIONS) {
      repo.setActive(actor.accountId, false);
      expect(await access.authorise(actor, person, required)).toEqual(refused);
      repo.setActive(actor.accountId, true);
      expect(await access.authorise(actor, person, required)).toEqual({ allowed: true, via });
    }
  });

  it('says the same as to a stranger, also about a person who does not exist', async () => {
    const { access, repo } = shared();
    const answers = async (actor: Actor): Promise<readonly unknown[]> =>
      Promise.all(
        [person, asPersonId('missing')].flatMap((id) =>
          ACTIONS.map((required) => access.authorise(actor, id, required)),
        ),
      );
    const strangers = await answers({ accountId: asAccountId('carol'), role: 'user' });
    for (const who of [alice, bob, admin]) repo.setActive(who.accountId, false);
    for (const who of [alice, bob, admin]) expect(await answers(who)).toEqual(strangers);
  });

  it('[isolation-rule-3] takes nothing from the helpers of a disabled owner', async () => {
    const { access, repo } = shared();
    repo.setActive(alice.accountId, false);
    for (const required of ACTIONS) {
      expect(await access.authorise(bob, person, required)).toEqual({
        allowed: true,
        via: 'grant',
      });
    }
  });

  it.each(['findOwner', 'findGrant'] as const)(
    'says no more than to a stranger when something is damaged in %s',
    async (failing) => {
      const { repo } = shared();
      const error = new UnreadablePersonError(person, 'made.up');
      const access = new AccessService(new FailingAccessRepository(repo, failing, error));
      for (const who of [alice, bob]) repo.setActive(who.accountId, false);
      for (const who of [alice, bob]) {
        await expect(access.authorise(who, person, 'view')).rejects.toBeInstanceOf(
          UnreadableAccessError,
        );
      }
    },
  );
});
