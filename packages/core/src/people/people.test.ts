import {
  FakeClock,
  FakePersonFolders,
  FakePersonRepository,
  RecordingLogger,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { AccessService, type Actor } from '../access/authorise.js';
import { asAccountId, asPersonId, type PersonId } from '../ids.js';
import type { AccountRole } from '../ports/access-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import { PersonFolderError } from '../ports/person-folders.js';
import { People, type AgreedTo, type PersonResult } from './people.js';
import type { Person } from './person.js';
import { BEN, PLACES, SequentialUuids, ZOE } from './test-support.js';

const actor = (name: string, role: AccountRole = 'user'): Actor => ({
  accountId: asAccountId(name),
  role,
});
const owner = actor('account-owner');
const manager = actor('account-manager');
const viewer = actor('account-viewer');
const stranger = actor('account-stranger');
const admin = actor('account-admin', 'admin');
const nobody = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-999999999999');

const SELF: AgreedTo = { givenFor: 'self', wording: 'I agree.\n\nThis is my own request.' };

interface World {
  readonly people: People;
  readonly repository: FakePersonRepository;
  readonly folders: FakePersonFolders;
  readonly clock: FakeClock;
  readonly logger: RecordingLogger;
}

async function world(ids: IdGenerator = new SequentialUuids()): Promise<World> {
  const repository = new FakePersonRepository();
  const folders = new FakePersonFolders(repository);
  const clock = new FakeClock();
  const logger = new RecordingLogger();
  await folders.setUp();
  const people = new People({
    repository,
    access: new AccessService(repository),
    folders,
    places: PLACES,
    clock,
    ids,
    logger,
  });
  return { people, repository, folders, clock, logger };
}

function personOf(result: PersonResult): Person {
  if (!result.ok) throw new Error(`Refused: ${result.reason}`);
  return result.person;
}

/** Zoë, who is the owner's, with a manager and a viewer. */
async function worldWithZoe(): Promise<World & { readonly zoe: Person }> {
  const made = await world();
  const input = { profile: ZOE, displayName: 'Mum', consent: SELF };
  const zoe = personOf(await made.people.add(owner, input));
  made.repository.grant(zoe.id, manager.accountId, 'manage');
  made.repository.grant(zoe.id, viewer.accountId, 'view');
  return { ...made, zoe };
}

describe('[isolation-rule-1] adding a person', () => {
  it('gives them an id from the generator, a row and a folder', async () => {
    const { people, repository, folders } = await world();
    const person = personOf(await people.add(owner, { profile: ZOE }));
    expect(person).toEqual({
      id: '0c6d3b1e-5f0a-4b7e-9d53-000000000001',
      displayName: 'Zoë Example',
      startingSet: 'people-search',
      reviewMode: 'every_batch',
      profile: ZOE,
      profileVersion: 1,
      consent: undefined,
    });
    expect(await repository.find(person.id)).toEqual(person);
    expect(await repository.findOwner(person.id)).toBe(owner.accountId);
    expect(await folders.open(person.id)).toContain(person.id);
  });

  it('makes no second folder for anybody, and none for a refused person', async () => {
    const { people, repository } = await world();
    expect(await people.add(owner, { profile: { ...ZOE, name: '' } })).toMatchObject({
      ok: false,
      reason: 'invalid',
      problems: [{ field: 'name' }],
    });
    expect(await repository.listFor(owner.accountId)).toEqual([]);
    expect(await repository.hasAnyFolder()).toBe(false);
  });

  it('leaves nobody behind when the folder cannot be made, and logs why without personal data', async () => {
    const { people, repository, folders, logger } = await world();
    folders.mounted = false;
    const adding = people.add(owner, { profile: ZOE, consent: SELF });
    await expect(adding).rejects.toMatchObject({ problem: 'no-data' });
    expect(await repository.listFor(owner.accountId)).toEqual([]);
    expect(await repository.listWithoutFolder()).toEqual([]);
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: 'A person was not added: their folder could not be made',
        fields: { error: 'PersonFolderError', problem: 'no-data', affects: 'everybody' },
      },
    ]);

    folders.mounted = true;
    expect(await people.add(owner, { profile: ZOE, consent: SELF })).toMatchObject({ ok: true });
  });

  it('never repeats the text of an error in the log', async () => {
    const { people, folders, logger } = await world();
    const broken = Object.assign(new Error('/data/people/marker: no space'), { code: 'ENOSPC' });
    folders.create = () => Promise.reject(broken);
    await expect(people.add(owner, { profile: ZOE })).rejects.toBe(broken);
    expect(logger.entries).toMatchObject([{ fields: { error: 'Error', code: 'ENOSPC' } }]);
    expect(logger.contains('marker')).toBe(false);
    expect(logger.contains('Zoë')).toBe(false);
  });

  it('keeps the person when the folder was already made', async () => {
    const { people, repository, folders } = await world();
    const create = folders.create.bind(folders);
    folders.create = async (personId) => {
      await create(personId);
      await create(personId);
    };
    const person = personOf(await people.add(owner, { profile: ZOE }));
    expect(await repository.find(person.id)).toEqual(person);
  });

  it('keeps the person when making the folder fails after it was recorded', async () => {
    const { people, repository, folders, logger } = await world();
    const create = folders.create.bind(folders);
    folders.create = async (personId) => {
      await create(personId);
      throw new PersonFolderError('disk', 'The answer was lost', 'everybody');
    };
    const person = personOf(await people.add(owner, { profile: ZOE }));
    expect(await repository.folderStatus(person.id)).toBe('made');
    expect(logger.entries).toMatchObject([{ level: 'warn', fields: { problem: 'disk' } }]);
  });

  it('keeps the person for the next start when they cannot be taken back either', async () => {
    const { people, repository, folders, logger } = await world();
    folders.mounted = false;
    repository.removeWithoutFolder = () => Promise.reject(new Error('marker'));
    await expect(people.add(owner, { profile: ZOE })).rejects.toMatchObject({ problem: 'no-data' });
    expect(await repository.listWithoutFolder()).toHaveLength(1);
    expect(logger.entries.map(({ level }) => level)).toEqual(['error', 'error']);
    expect(logger.contains('marker')).toBe(false);
  });

  it('goes on when the person was saved and only the answer was lost', async () => {
    const { people, repository, folders } = await world();
    const add = repository.add.bind(repository);
    repository.add = async (person) => {
      await add(person);
      throw new Error('The connection is gone');
    };
    const person = personOf(await people.add(owner, { profile: ZOE, consent: SELF }));
    expect(person.consent?.wording).toBe(SELF.wording);
    expect(await folders.open(person.id)).toContain(person.id);
  });

  it('makes no folder when the person was not saved, and says so', async () => {
    const { people, repository, logger } = await world();
    const broken = new Error('The database is gone');
    repository.add = () => Promise.reject(broken);
    await expect(people.add(owner, { profile: ZOE })).rejects.toBe(broken);
    repository.find = () => Promise.reject(new Error('Still gone'));
    await expect(people.add(owner, { profile: ZOE })).rejects.toBe(broken);
    expect(await repository.hasAnyFolder()).toBe(false);
    expect(logger.entries).toEqual([]);
  });

  it('[isolation-rule-2] never takes somebody else for the new person when an id comes twice', async () => {
    const taken = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
    const { people, repository } = await world({ newId: () => taken });
    const zoe = personOf(await people.add(owner, { profile: ZOE }));
    await expect(people.add(stranger, { profile: BEN })).rejects.toThrow('already taken');
    expect(await repository.find(taken)).toEqual(zoe);
    expect(await people.list(stranger)).toEqual([]);
  });

  it('refuses the same person twice, and says who it is', async () => {
    const { people, repository, folders, zoe } = await worldWithZoe();
    folders.writeLetters(zoe.id, 'letters');
    const again = { profile: { ...ZOE, name: ' ZOË  EXAMPLE', city: 'Perth' }, consent: SELF };
    const result = await people.add(owner, again);
    expect(result).toEqual({ ok: false, reason: 'already-added', personId: zoe.id });
    expect(await repository.find(zoe.id)).toEqual(zoe);
    expect(await repository.listFor(owner.accountId)).toEqual([zoe.id]);
    expect(folders.readLetters(zoe.id)).toBe('letters');
  });

  it('says nothing about the same person in another account', async () => {
    const { people, zoe } = await worldWithZoe();
    for (const other of [stranger, manager, admin]) {
      expect(personOf(await people.add(other, { profile: ZOE })).id).not.toBe(zoe.id);
    }
  });

  it('finishes a person who had no folder yet when they are added again, and never removes them', async () => {
    const { people, repository, folders } = await world();
    const remove = repository.removeWithoutFolder.bind(repository);
    folders.mounted = false;
    repository.removeWithoutFolder = () => Promise.reject(new Error('gone'));
    await expect(people.add(owner, { profile: ZOE })).rejects.toThrow();
    repository.removeWithoutFolder = remove;
    const [half] = await repository.listWithoutFolder();

    await expect(people.add(owner, { profile: ZOE })).rejects.toMatchObject({ problem: 'no-data' });
    expect(await repository.listFor(owner.accountId)).toEqual([half]);

    folders.mounted = true;
    const result = await people.add(owner, { profile: ZOE });
    expect(result).toEqual({ ok: false, reason: 'already-added', personId: half });
    expect(await repository.listWithoutFolder()).toEqual([]);
  });

  it('makes no new folder in place of one that is gone when they are added again', async () => {
    const { people, folders, zoe } = await worldWithZoe();
    folders.lose(zoe.id);
    expect(await people.add(owner, { profile: ZOE })).toMatchObject({ reason: 'already-added' });
    await expect(folders.open(zoe.id)).rejects.toMatchObject({ problem: 'missing' });
  });

  it('adds two people at once, each with their own folder', async () => {
    const { people, folders } = await world();
    const results = await Promise.all([
      people.add(owner, { profile: ZOE }),
      people.add(owner, { profile: BEN }),
    ]);
    const [zoe, ben] = results.map(personOf);
    expect(zoe?.profile).toEqual(ZOE);
    expect(ben?.profile).toEqual(BEN);
    expect(await folders.open(zoe?.id ?? nobody)).not.toBe(await folders.open(ben?.id ?? nobody));
  });
});

describe('[isolation-rule-2] who may see and change a person', () => {
  type Call = (
    people: People,
    actor: Actor,
    personId: PersonId,
  ) => Promise<{ readonly ok: boolean }>;
  const reads: [string, Call][] = [
    ['find', (people, who, id) => people.find(who, id)],
    ['listConsents', (people, who, id) => people.listConsents(who, id)],
  ];
  const changes: [string, Call][] = [
    [
      'changeProfile',
      (people, who, id) => people.changeProfile(who, id, { basedOn: 1, profile: BEN }),
    ],
    [
      'changeProfile with wrong details',
      (people, who, id) => people.changeProfile(who, id, { basedOn: 7, profile: 'marker' }),
    ],
    [
      'changeSettings',
      (people, who, id) => people.changeSettings(who, id, { displayName: 'Marker' }),
    ],
    ['giveConsent', (people, who, id) => people.giveConsent(who, id, { basedOn: 1, ...SELF })],
    [
      'giveConsent for other details',
      (people, who, id) => people.giveConsent(who, id, { basedOn: 7, ...SELF }),
    ],
  ];

  it.each([...reads, ...changes])(
    'refuses a stranger, an admin and an unknown person: %s',
    async (_name, call) => {
      const { people, repository, zoe } = await worldWithZoe();
      for (const who of [stranger, admin]) {
        const refused = { ok: false, reason: 'no_access' };
        expect(await call(people, who, zoe.id)).toEqual(refused);
      }
      const unknown = await call(people, owner, nobody);
      expect(unknown).toEqual({ ok: false, reason: 'no_such_person' });
      expect(await repository.find(zoe.id)).toEqual(zoe);
      expect(await repository.listConsents(zoe.id)).toHaveLength(1);
    },
  );

  it.each(changes)('refuses somebody who may only look: %s', async (_name, call) => {
    const { people, repository, zoe } = await worldWithZoe();
    const refused = { ok: false, reason: 'insufficient_right' };
    expect(await call(people, viewer, zoe.id)).toEqual(refused);
    expect(await repository.find(zoe.id)).toEqual(zoe);
    expect(await repository.listConsents(zoe.id)).toHaveLength(1);
  });

  it.each(reads)('shows a person to those who may look: %s', async (_name, call) => {
    const { people, zoe } = await worldWithZoe();
    for (const who of [owner, manager, viewer]) {
      expect(await call(people, who, zoe.id)).toMatchObject({ ok: true });
    }
  });

  it('lists only the people of the actor, and none for an admin', async () => {
    const { people, zoe } = await worldWithZoe();
    const ben = personOf(await people.add(manager, { profile: BEN }));
    expect(await people.list(owner)).toEqual([zoe]);
    expect(await people.list(viewer)).toEqual([zoe]);
    expect(new Set(await people.list(manager))).toEqual(new Set([zoe, ben]));
    expect(await people.list(stranger)).toEqual([]);
    expect(await people.list(admin)).toEqual([]);
  });

  it('lets the access check decide about each person on the list', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    repository.listFor = () => Promise.resolve([zoe.id, nobody]);
    expect(await people.list(stranger)).toEqual([]);
    expect(await people.list(owner)).toEqual([zoe]);
  });
});

describe('[consent] who agreed, to what and for whom', () => {
  it('stores the actor, the time, for whom and all of the wording', async () => {
    const { people, clock, zoe } = await worldWithZoe();
    expect(zoe.consent).toEqual({
      givenBy: owner.accountId,
      givenAt: clock.now(),
      givenFor: 'self',
      wording: SELF.wording,
      profileVersion: 1,
    });
    clock.advanceMs(60_000);
    const guardian: AgreedTo = { givenFor: 'guardian', wording: 'I am the guardian.' };
    const given = await people.giveConsent(manager, zoe.id, { basedOn: 1, ...guardian });
    expect(personOf(given).consent).toEqual({
      ...guardian,
      givenBy: manager.accountId,
      givenAt: clock.now(),
      profileVersion: 1,
    });
    expect(await people.listConsents(owner, zoe.id)).toEqual({
      ok: true,
      consents: [zoe.consent, personOf(given).consent],
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['no wording', { givenFor: 'self', wording: ' \n' }],
    ['a wording that is no text', { givenFor: 'self', wording: 5 }],
    ['nobody it is for', { wording: SELF.wording }],
    ['somebody else it is for', { givenFor: 'marker', wording: SELF.wording }],
  ])('refuses a consent with %s, and saves nothing with it', async (_what, wrong) => {
    const { people, repository, zoe } = await worldWithZoe();
    const consent = wrong as unknown as AgreedTo;
    const refused = { ok: false, reason: 'invalid', problems: [{ field: 'consent' }] };
    const answers = [
      await people.add(owner, { profile: BEN, consent }),
      await people.changeProfile(owner, zoe.id, { basedOn: 1, profile: BEN, consent }),
      await people.giveConsent(owner, zoe.id, { basedOn: 1, ...consent }),
    ];
    for (const answer of answers) expect(answer).toMatchObject(refused);
    expect(JSON.stringify(answers)).not.toContain('marker');
    expect(await repository.listFor(owner.accountId)).toEqual([zoe.id]);
    expect(await repository.find(zoe.id)).toEqual(zoe);
  });

  it.each([
    ['name', { name: 'Zoë Newname' }],
    ['email', { email: 'zoe@example.org' }],
    ['otherEmails', { otherEmails: ['zoe@example.net'] }],
    ['replyOnly', { replyOnly: false }],
    ['city', { city: 'Perth' }],
    ['region', { region: '' }],
    ['country', { country: 'Austraalia' }],
    ['place', { place: 'other', country: 'Atlantis' }],
  ])('has to be given again after a change of %s', async (_field, change) => {
    const { people, zoe } = await worldWithZoe();
    const input = { basedOn: 1, profile: { ...ZOE, ...change }, placeConfirmed: true };
    const changed = personOf(await people.changeProfile(owner, zoe.id, input));
    expect(changed).toMatchObject({ profileVersion: 2, consent: undefined });
    const answer = await people.listConsents(owner, zoe.id);
    expect(answer).toEqual({ ok: true, consents: [zoe.consent] });
  });

  it('can be given together with the change', async () => {
    const { people, zoe } = await worldWithZoe();
    const input = { basedOn: 1, profile: { ...ZOE, city: 'Perth' }, consent: SELF };
    const changed = personOf(await people.changeProfile(manager, zoe.id, input));
    expect(changed.consent).toMatchObject({ givenBy: manager.accountId, profileVersion: 2 });
  });

  it('stays when the same details are saved again, or when a setting changes', async () => {
    const { people, zoe } = await worldWithZoe();
    const same = { basedOn: 1, profile: { ...ZOE, name: ' Zoë  Example ' } };
    expect(personOf(await people.changeProfile(owner, zoe.id, same))).toEqual(zoe);
    const settings = { displayName: 'Zoë', startingSet: 'all' } as const;
    const changed = personOf(await people.changeSettings(owner, zoe.id, settings));
    expect(changed).toEqual({ ...zoe, ...settings });
  });

  it('is saved when it comes with the details that are there already', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    const input = { basedOn: 1, profile: ZOE, consent: { ...SELF, wording: 'A new text' } };
    const changed = personOf(await people.changeProfile(owner, zoe.id, input));
    expect(changed.consent).toMatchObject({ wording: 'A new text', profileVersion: 1 });
    expect(await repository.listConsents(zoe.id)).toHaveLength(2);
  });

  it('is not taken for details that somebody else has changed since', async () => {
    const { people, zoe } = await worldWithZoe();
    const change = { basedOn: 1, profile: { ...ZOE, city: 'Perth' } };
    const now = personOf(await people.changeProfile(manager, zoe.id, change));
    const late = { ok: false, reason: 'changed-since', person: now };
    const inputs = { basedOn: 1, profile: ZOE, consent: SELF };
    expect(await people.giveConsent(owner, zoe.id, { basedOn: 1, ...SELF })).toEqual(late);
    expect(await people.changeProfile(owner, zoe.id, inputs)).toEqual(late);
    // A version that does not exist yet is no better.
    expect(await people.giveConsent(owner, zoe.id, { basedOn: 3, ...SELF })).toEqual(late);
    expect(await people.listConsents(owner, zoe.id)).toMatchObject({ consents: [zoe.consent] });
  });

  it('is not taken when the details change between the look and the save', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    const addConsent = repository.addConsent.bind(repository);
    repository.addConsent = async (personId, basedOn, consent) => {
      await repository.changeProfile(personId, basedOn, BEN, undefined);
      return addConsent(personId, basedOn, consent);
    };
    const result = await people.giveConsent(owner, zoe.id, { basedOn: 1, ...SELF });
    expect(result).toMatchObject({ reason: 'changed-since', person: { profile: BEN } });
    expect(result).toMatchObject({ person: { consent: undefined } });
  });

  it('needs details first', async () => {
    const { people, repository } = await world();
    repository.addWithoutProfile(nobody, owner.accountId);
    const early = await people.giveConsent(owner, nobody, { basedOn: 0, ...SELF });
    expect(early).toMatchObject({ reason: 'invalid', problems: [{ field: 'profile' }] });
    const input = { basedOn: 0, profile: ZOE, consent: SELF };
    const filled = personOf(await people.changeProfile(owner, nobody, input));
    expect(filled).toMatchObject({
      profile: ZOE,
      profileVersion: 1,
      consent: { givenFor: 'self' },
    });
  });
});

describe('[people] what is asked before anything is saved', () => {
  it('asks whether an unclear place is right, and saves it after a yes', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    const profile = { ...ZOE, name: 'Una Example', place: 'other', country: 'Atlantis' };
    const ask = { ok: false, reason: 'confirm-place', unclear: 'country' };
    expect(await people.add(owner, { profile })).toEqual(ask);
    expect(await people.changeProfile(owner, zoe.id, { basedOn: 1, profile })).toEqual(ask);
    expect(await repository.listFor(owner.accountId)).toEqual([zoe.id]);
    expect(await repository.find(zoe.id)).toEqual(zoe);
    const added = await people.add(owner, { profile, placeConfirmed: true });
    expect(personOf(added).profile).toEqual(profile);
  });

  it('refuses settings that it does not know, and does not repeat them', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    for (const [field, value] of [
      ['displayName', ' '],
      ['displayName', 'marker\n'],
      ['displayName', 'marker'.repeat(100)],
      ['startingSet', 'marker'],
      ['reviewMode', 'marker'],
    ] as const) {
      const wrong = { [field]: value };
      const refused = { ok: false, reason: 'invalid', problems: [{ field }] };
      const answers = [
        await people.changeSettings(owner, zoe.id, wrong),
        await people.add(owner, { profile: BEN, ...wrong }),
      ];
      for (const answer of answers) expect(answer).toMatchObject(refused);
      expect(JSON.stringify(answers)).not.toContain('marker');
    }
    expect(await repository.find(zoe.id)).toEqual(zoe);
    expect(await repository.listFor(owner.accountId)).toEqual([zoe.id]);
  });

  it('says that a person is gone when they are removed in between', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    repository.find = () => Promise.resolve(undefined);
    const gone = { ok: false, reason: 'no_such_person' };
    expect(await people.find(owner, zoe.id)).toEqual(gone);
    expect(await people.giveConsent(owner, zoe.id, { basedOn: 1, ...SELF })).toEqual(gone);
    expect(await people.changeProfile(owner, zoe.id, { basedOn: 1, profile: ZOE })).toEqual(gone);
    expect(await people.changeSettings(owner, zoe.id, { displayName: 'Zoë' })).toEqual(gone);
    expect(await people.list(owner)).toEqual([]);
  });
});
