import {
  FakeClock,
  FakePersonFolders,
  FakePersonRepository,
  RecordingAudit,
  RecordingLogger,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { AccessService, type Actor } from '../access/authorise.js';
import { asAccountId, asPersonId, type PersonId } from '../ids.js';
import type { AccountRole } from '../ports/access-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import { PersonFolderError } from '../ports/person-folders.js';
import { UnreadablePersonError } from '../ports/person-repository.js';
import { FEWEST_COMPANIES, type AddsCompanies } from './more-companies.js';
import {
  People,
  type AgreedTo,
  type NewPersonInput,
  type PersonResult,
  type SettingsInput,
} from './people.js';
import type { Person } from './person.js';
import { BEN, PLACES, SequentialUuids, ZOE } from './test-support.js';

/** With an id in the form of the app's own ones, because the audit trail takes no others. */
const actor = (digit: string, role: AccountRole = 'user'): Actor => ({
  accountId: asAccountId(`acc00000-0000-4000-8000-00000000000${digit}`),
  role,
});
const owner = actor('1');
const manager = actor('2');
const viewer = actor('3');
const stranger = actor('4');
const admin = actor('5', 'admin');
const nobody = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-999999999999');

const NOBODY = { people: [], unreadable: [] };
const SELF: AgreedTo = { givenFor: 'self', wording: 'I agree.\n\nThis is my own request.' };

interface World {
  readonly people: People;
  readonly repository: FakePersonRepository;
  readonly folders: FakePersonFolders;
  readonly clock: FakeClock;
  readonly logger: RecordingLogger;
  readonly audit: RecordingAudit;
}

async function world(ids: IdGenerator = new SequentialUuids()): Promise<World> {
  const repository = new FakePersonRepository();
  const folders = new FakePersonFolders(repository);
  const clock = new FakeClock();
  const logger = new RecordingLogger();
  const audit = new RecordingAudit(clock);
  await folders.setUp();
  const people = new People({
    repository,
    audit,
    access: new AccessService(repository),
    folders,
    places: PLACES,
    clock,
    ids,
    logger,
  });
  return { people, repository, folders, clock, logger, audit };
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
      isSetUp: false,
      sendsByHand: false,
      id: '0c6d3b1e-5f0a-4b7e-9d53-000000000001',
      displayName: 'Zoë Example',
      startingSet: 'people-search',
      workContacts: false,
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
    expect(await repository.listFor(owner.accountId)).toEqual({ ids: [], leftOut: [] });
    expect(await repository.hasAnyFolder()).toBe(false);
  });

  it('leaves nobody behind when the folder cannot be made, and logs why without personal data', async () => {
    const { people, repository, folders, logger } = await world();
    folders.mounted = false;
    const adding = await people.add(owner, { profile: ZOE, consent: SELF });
    expect(adding).toEqual({ ok: false, reason: 'folder-failed', problemCode: 'DISK-02' });
    expect(await repository.listFor(owner.accountId)).toEqual({ ids: [], leftOut: [] });
    expect(await repository.listWithoutFolder()).toEqual([]);
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: 'A person was not added: their folder could not be made',
        fields: {
          error: 'PersonFolderError',
          problem: 'no-data',
          affects: 'everybody',
          problemCode: 'DISK-02',
        },
      },
    ]);

    folders.mounted = true;
    expect(await people.add(owner, { profile: ZOE, consent: SELF })).toMatchObject({ ok: true });
  });

  it('says which page of the help fits, when the disk or the database is at fault', async () => {
    const { people, folders, logger } = await world();
    for (const [error, problemCode] of [
      [new PersonFolderError('disk', 'It is full', 'everybody'), 'DISK-01'],
      [new PersonFolderError('unsafe', 'It is a link', 'this-person'), 'DISK-02'],
      [new Error('something else'), 'APP-01'],
    ] as const) {
      folders.create = () => Promise.reject(error);
      expect(await people.add(owner, { profile: ZOE })).toMatchObject({ problemCode });
      expect(logger.entries.at(-1)).toMatchObject({ level: 'error', fields: { problemCode } });
    }
  });

  it('never repeats the text of an error in the log', async () => {
    const { people, folders, logger } = await world();
    const broken = Object.assign(new Error('/data/people/marker: no space'), { code: 'ENOSPC' });
    folders.create = () => Promise.reject(broken);
    expect(await people.add(owner, { profile: ZOE })).toMatchObject({ reason: 'folder-failed' });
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
    const gone = Object.assign(new TypeError('marker'), { code: 'GONE' });
    repository.removeWithoutFolder = () => Promise.reject(gone);
    expect(await people.add(owner, { profile: ZOE })).toMatchObject({ reason: 'folder-failed' });
    expect(await repository.listWithoutFolder()).toHaveLength(1);
    // One entry for both, with both causes.
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: expect.stringContaining('taking the person back failed too') as string,
        fields: {
          error: 'PersonFolderError',
          problem: 'no-data',
          affects: 'everybody',
          problemCode: 'DISK-02',
          takingBack: { error: 'TypeError', code: 'GONE' },
        },
      },
    ]);
    expect(logger.contains('marker')).toBe(false);
  });

  it('goes on when the person was saved and only the answer was lost, and leaves that in the log', async () => {
    const { people, repository, folders, logger } = await world();
    const add = repository.add.bind(repository);
    repository.add = async (person) => {
      await add(person);
      throw Object.assign(new Error('The connection of Zoë is gone'), { code: 'ECONNRESET' });
    };
    const person = personOf(await people.add(owner, { profile: ZOE, consent: SELF }));
    expect(person.consent?.wording).toBe(SELF.wording);
    expect(await folders.open(person.id)).toContain(person.id);
    expect(logger.entries).toMatchObject([
      { level: 'warn', fields: { error: 'Error', code: 'ECONNRESET' } },
    ]);
    expect(logger.contains('Zoë')).toBe(false);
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
    expect(await people.list(stranger)).toEqual(NOBODY);
  });

  it('refuses the same person twice, and says who it is', async () => {
    const { people, repository, folders, zoe } = await worldWithZoe();
    folders.writeLetters(zoe.id, 'letters');
    const again = { profile: { ...ZOE, name: ' ZOË  EXAMPLE', city: 'Perth' }, consent: SELF };
    const result = await people.add(owner, again);
    expect(result).toEqual({ ok: false, reason: 'already-added', personId: zoe.id });
    expect(await repository.find(zoe.id)).toEqual(zoe);
    expect(await repository.listFor(owner.accountId)).toEqual({ ids: [zoe.id], leftOut: [] });
    expect(folders.readLetters(zoe.id)).toBe('letters');
  });

  it('says nothing about the same person in another account', async () => {
    const { people, zoe } = await worldWithZoe();
    for (const other of [stranger, manager, admin]) {
      expect(personOf(await people.add(other, { profile: ZOE })).id).not.toBe(zoe.id);
    }
  });

  it('finishes a person who had no folder yet when they are added again, and never removes them', async () => {
    const { people, repository, folders, logger } = await world();
    const remove = repository.removeWithoutFolder.bind(repository);
    folders.mounted = false;
    repository.removeWithoutFolder = () => Promise.reject(new Error('gone'));
    const failed = { ok: false, reason: 'folder-failed', problemCode: 'DISK-02' };
    expect(await people.add(owner, { profile: ZOE })).toEqual(failed);
    repository.removeWithoutFolder = remove;
    const [half] = await repository.listWithoutFolder();

    expect(await people.add(owner, { profile: ZOE })).toEqual(failed);
    expect(await repository.listFor(owner.accountId)).toEqual({ ids: [half], leftOut: [] });
    expect(logger.entries).toHaveLength(2);
    expect(logger.entries[1]).toMatchObject({ level: 'error', fields: { problem: 'no-data' } });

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
    [
      'changeSettings to more companies',
      (people, who, id) => people.changeSettings(who, id, { workContacts: true }),
    ],
    ['giveConsent', (people, who, id) => people.giveConsent(who, id, { basedOn: 1, ...SELF })],
    [
      'giveConsent for other details',
      (people, who, id) => people.giveConsent(who, id, { basedOn: 7, ...SELF }),
    ],
    ['takeBackConsent', (people, who, id) => people.takeBackConsent(who, id)],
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
    expect(await people.list(owner)).toEqual({ people: [zoe], unreadable: [] });
    expect(await people.list(viewer)).toEqual({ people: [zoe], unreadable: [] });
    expect(new Set((await people.list(manager)).people)).toEqual(new Set([zoe, ben]));
    expect(await people.list(stranger)).toEqual(NOBODY);
    expect(await people.list(admin)).toEqual(NOBODY);
  });

  it('lets the access check decide about each person on the list', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    repository.listFor = () => Promise.resolve({ ids: [zoe.id, nobody], leftOut: [] });
    expect(await people.list(stranger)).toEqual(NOBODY);
    expect(await people.list(owner)).toEqual({ people: [zoe], unreadable: [] });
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
    const given = await people.giveConsent(owner, zoe.id, { basedOn: 1, ...guardian });
    expect(personOf(given).consent).toEqual({
      ...guardian,
      givenBy: owner.accountId,
      givenAt: clock.now(),
      profileVersion: 1,
    });
    expect(await people.listConsents(owner, zoe.id)).toEqual({
      ok: true,
      consents: [zoe.consent, personOf(given).consent],
    });
  });

  it.each<[string, AgreedTo]>([
    ['for themselves', SELF],
    ['as a guardian', { ...SELF, givenFor: 'guardian' }],
  ])(
    'is only for the owner to give, not for a helper who may change the person: %s',
    async (_for, consent) => {
      const { people, repository, zoe } = await worldWithZoe();
      // Also when the owner was given a right, as a leftover from before.
      repository.grant(zoe.id, owner.accountId, 'view');
      const refused = { ok: false, reason: 'only-owner-consents' };
      const changed = { basedOn: 1, profile: { ...ZOE, city: 'Perth' }, consent };
      const same = { basedOn: 1, profile: ZOE, consent };
      expect(await people.giveConsent(manager, zoe.id, { basedOn: 1, ...consent })).toEqual(
        refused,
      );
      expect(await people.changeProfile(manager, zoe.id, changed)).toEqual(refused);
      expect(await people.changeProfile(manager, zoe.id, same)).toEqual(refused);
      expect(await repository.find(zoe.id)).toEqual(zoe);
      expect(await repository.listConsents(zoe.id)).toHaveLength(1);
      expect(
        personOf(await people.giveConsent(owner, zoe.id, { basedOn: 1, ...consent })),
      ).toMatchObject({ consent: { givenBy: owner.accountId, givenFor: consent.givenFor } });
    },
  );

  it('ends when a helper changes the details, until the owner agrees to the new ones', async () => {
    const { people, zoe } = await worldWithZoe();
    const change = { basedOn: 1, profile: { ...ZOE, city: 'Perth' } };
    expect(personOf(await people.changeProfile(manager, zoe.id, change)).consent).toBeUndefined();
    const again = await people.giveConsent(owner, zoe.id, { basedOn: 2, ...SELF });
    expect(personOf(again).consent).toMatchObject({ profileVersion: 2 });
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
    expect(await repository.listFor(owner.accountId)).toEqual({ ids: [zoe.id], leftOut: [] });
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
  ])('has to be given again after a change of only %s', async (field, change) => {
    const { people, zoe } = await worldWithZoe();
    const profile = { ...ZOE, ...change };
    const input = { basedOn: 1, profile, placeConfirmed: true };
    const changed = personOf(await people.changeProfile(owner, zoe.id, input));
    expect(changed).toMatchObject({ profileVersion: 2, consent: undefined });
    // Nothing but this one field is another one, and what was typed is what is there.
    const now: Record<string, unknown> = { ...changed.profile };
    expect({ ...now, [field]: undefined }).toEqual({ ...ZOE, [field]: undefined });
    expect(now[field] ?? '').toEqual(field === 'replyOnly' ? '' : profile[field as 'city']);
    const answer = await people.listConsents(owner, zoe.id);
    expect(answer).toEqual({ ok: true, consents: [zoe.consent] });
  });

  it('has to be given again after a change of only place, which decides the law that letters name', async () => {
    const { people } = await world();
    // Without a region, no other field says which state it is.
    const inTexas = {
      name: 'Tex Example',
      email: 'tex@example.org',
      city: 'Exampleton',
      country: 'United States',
      place: 'us_other',
    };
    const add = { profile: inTexas, placeConfirmed: true, consent: SELF };
    const { id } = personOf(await people.add(owner, add));
    const profile = { ...inTexas, place: 'colorado' };
    const moved = await people.changeProfile(owner, id, {
      basedOn: 1,
      profile,
      placeConfirmed: true,
    });
    expect(personOf(moved)).toMatchObject({ profile, profileVersion: 2, consent: undefined });
  });

  it('can be given together with the change', async () => {
    const { people, zoe } = await worldWithZoe();
    const input = { basedOn: 1, profile: { ...ZOE, city: 'Perth' }, consent: SELF };
    const changed = personOf(await people.changeProfile(owner, zoe.id, input));
    expect(changed.consent).toMatchObject({ givenBy: owner.accountId, profileVersion: 2 });
  });

  it('stays when the same details are saved again, or when a setting changes', async () => {
    const { people, zoe } = await worldWithZoe();
    const same = { basedOn: 1, profile: { ...ZOE, name: ' Zoë  Example ' } };
    expect(personOf(await people.changeProfile(owner, zoe.id, same))).toEqual(zoe);
    const settings = { displayName: 'Zoë', reviewMode: 'every_batch' } as const;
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
      await repository.changeProfile(personId, basedOn, { profile: BEN });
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

describe('[consent] taken back', () => {
  /** Zoë, whose consent was taken back a minute after it was given. */
  async function zoeTakenBack(): Promise<
    World & { readonly zoe: Person; readonly now: Person; readonly at: Date }
  > {
    const made = await worldWithZoe();
    made.clock.advanceMs(60_000);
    const now = personOf(await made.people.takeBackConsent(owner, made.zoe.id));
    return { ...made, now, at: made.clock.now() };
  }

  it('does not count any more, and all else about the person stays', async () => {
    const { people, zoe, now } = await zoeTakenBack();
    expect(now.consent).toBeUndefined();
    expect(now).toEqual({ ...zoe, consent: undefined, profileVersion: 2 });
    expect(personOf(await people.find(owner, zoe.id))).toEqual(now);
  });

  it('stays in the history, with who took it back and when, for all who may look', async () => {
    const { people, zoe, at } = await zoeTakenBack();
    const takenBack = { by: owner.accountId, at };
    const history = { ok: true, consents: [{ ...zoe.consent, takenBack }] };
    for (const who of [owner, manager, viewer]) {
      expect(await people.listConsents(who, zoe.id)).toEqual(history);
    }
  });

  it.each([
    ['manage', manager],
    ['view', viewer],
  ] as const)(
    '[isolation-rule-2] is for a helper with %s only when the owner allowed it to them',
    async (right, helper) => {
      const { people, repository, clock, zoe } = await worldWithZoe();
      const refused = { ok: false, reason: 'insufficient_right' };
      expect(await people.takeBackConsent(helper, zoe.id)).toEqual(refused);
      expect(await repository.find(zoe.id)).toEqual(zoe);

      repository.grant(zoe.id, helper.accountId, right, ['take-back-consent']);
      clock.advanceMs(60_000);
      const now = personOf(await people.takeBackConsent(helper, zoe.id));
      expect(now.consent).toBeUndefined();
      expect(await people.listConsents(owner, zoe.id)).toMatchObject({
        consents: [
          {
            givenBy: owner.accountId,
            takenBack: { by: helper.accountId, at: clock.now() },
          },
        ],
      });
      // It does not let them agree again, or for the first time.
      const agreed = await people.giveConsent(helper, zoe.id, { basedOn: 2, ...SELF });
      expect(agreed).toMatchObject({ ok: false });
      const again = await people.giveConsent(owner, zoe.id, { basedOn: 2, ...SELF });
      expect(personOf(again).consent).toMatchObject({ givenBy: owner.accountId });
    },
  );

  it('counts again only when somebody agrees again', async () => {
    const { people, clock, zoe, at } = await zoeTakenBack();
    clock.advanceMs(60_000);
    const again = { ...SELF, wording: 'Agreed again' };
    const given = personOf(await people.giveConsent(owner, zoe.id, { basedOn: 2, ...again }));
    expect(given.consent).toEqual({
      ...again,
      givenBy: owner.accountId,
      givenAt: clock.now(),
      profileVersion: 2,
    });
    expect(await people.listConsents(owner, zoe.id)).toEqual({
      ok: true,
      consents: [{ ...zoe.consent, takenBack: { by: owner.accountId, at } }, given.consent],
    });
    expect(personOf(await people.takeBackConsent(owner, zoe.id)).consent).toBeUndefined();
  });

  it('changes nothing the second time, or when there was none', async () => {
    const { people, repository, clock, zoe, now } = await zoeTakenBack();
    const before = await repository.listConsents(zoe.id);
    clock.advanceMs(60_000);
    expect(personOf(await people.takeBackConsent(owner, zoe.id))).toEqual(now);
    expect(await repository.listConsents(zoe.id)).toEqual(before);

    const ben = personOf(await people.add(owner, { profile: BEN }));
    expect(personOf(await people.takeBackConsent(owner, ben.id))).toEqual(ben);
    expect(await repository.listConsents(ben.id)).toEqual([]);
    repository.addWithoutProfile(nobody, owner.accountId);
    const empty = personOf(await people.takeBackConsent(owner, nobody));
    expect(empty).toMatchObject({ profile: undefined, profileVersion: 0, consent: undefined });
  });

  it.each<[string, (people: People, id: PersonId) => Promise<PersonResult>]>([
    ['agrees', (people, id) => people.giveConsent(owner, id, { basedOn: 1, ...SELF })],
    [
      'saves the same details and agrees',
      (people, id) => people.changeProfile(owner, id, { basedOn: 1, profile: ZOE, consent: SELF }),
    ],
    [
      'saves other details and agrees',
      (people, id) =>
        people.changeProfile(owner, id, {
          basedOn: 1,
          profile: { ...ZOE, city: 'Perth' },
          consent: SELF,
        }),
    ],
  ])(
    'is not brought back by a screen that was open since before, and %s',
    async (_what, oldScreen) => {
      const { people, repository, zoe, now } = await zoeTakenBack();
      const answer = await oldScreen(people, zoe.id);
      expect(answer).toEqual({ ok: false, reason: 'changed-since', person: now });
      expect(await repository.find(zoe.id)).toEqual(now);
      expect(await repository.listConsents(zoe.id)).toHaveLength(1);
    },
  );

  it('is not brought back by adding the same person again', async () => {
    const { people, repository, zoe, now } = await zoeTakenBack();
    const again = await people.add(owner, { profile: ZOE, consent: SELF });
    expect(again).toEqual({ ok: false, reason: 'already-added', personId: zoe.id });
    expect(await repository.find(zoe.id)).toEqual(now);
  });

  it('is not brought back by an old screen when the record was damaged since', async () => {
    const { people, repository, zoe } = await zoeTakenBack();
    repository.makeUnreadable(zoe.id);
    // Neither by one that shows details, nor by an empty one of an earlier time when nobody could read
    // them.
    for (const basedOn of [0, 1, 2]) {
      const input = { basedOn, profile: ZOE, consent: SELF };
      const answer = await people.changeProfile(owner, zoe.id, input);
      expect(answer).toEqual({ ok: false, reason: 'unreadable' });
    }
    const repaired = await people.changeProfile(owner, zoe.id, { basedOn: 1, profile: ZOE });
    expect(personOf(repaired).consent).toBeUndefined();
  });

  it('is not brought back by an answer that is saved in the same moment', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    const addConsent = repository.addConsent.bind(repository);
    repository.addConsent = async (personId, basedOn, consent) => {
      await people.takeBackConsent(owner, personId);
      return addConsent(personId, basedOn, consent);
    };
    const late = await people.giveConsent(owner, zoe.id, { basedOn: 1, ...SELF });
    expect(late).toMatchObject({ reason: 'changed-since', person: { consent: undefined } });
    expect((await repository.find(zoe.id))?.consent).toBeUndefined();
  });

  it('is not needed to change the person', async () => {
    const { people, zoe } = await zoeTakenBack();
    const settings = await people.changeSettings(manager, zoe.id, { displayName: 'Zoë' });
    expect(personOf(settings)).toMatchObject({ displayName: 'Zoë', consent: undefined });
    const change = { basedOn: 2, profile: { ...ZOE, city: 'Perth' } };
    const changed = personOf(await people.changeProfile(manager, zoe.id, change));
    expect(changed).toMatchObject({ profileVersion: 3, consent: undefined });
  });

  it('says that a person is gone when they are removed in between', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    repository.takeBackConsent = async (personId) => {
      await repository.removeWithoutFolder(personId);
      return false;
    };
    repository.find = () => Promise.resolve(undefined);
    expect(await people.takeBackConsent(owner, zoe.id)).toEqual({
      ok: false,
      reason: 'no_such_person',
    });
  });

  it('passes on that the database did not answer, so that nobody takes it for done', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    repository.takeBackConsent = () => Promise.reject(new Error('gone'));
    await expect(people.takeBackConsent(owner, zoe.id)).rejects.toThrow('gone');
  });
});

describe('[consent] more companies that get the name and address', () => {
  const FEWEST = { startingSet: 'people-search', workContacts: false } as const;
  const yesTo = (
    ...settings: readonly AddsCompanies[]
  ): NonNullable<SettingsInput['moreCompaniesConfirmed']> => ({
    companies: 31,
    settings,
    basedOn: 1,
    countedFrom: FEWEST,
  });
  const ABROAD = { ...ZOE, city: 'Leeds', region: 'Yorkshire', country: 'UK', place: 'uk' };
  const MORE = [
    ['all brokers', { startingSet: 'all' }, ['startingSet']],
    ['sellers of work contact details', { workContacts: true }, ['workContacts']],
    ['both', { startingSet: 'all', workContacts: true }, ['startingSet', 'workContacts']],
  ] as const;

  /** Zoë, with a yes to all of them. */
  async function zoeWithAll(): ReturnType<typeof worldWithZoe> {
    const made = await worldWithZoe();
    const input = { ...MORE[2][1], moreCompaniesConfirmed: yesTo(...MORE[2][2]) };
    const zoe = personOf(await made.people.changeSettings(owner, made.zoe.id, input));
    return { ...made, zoe };
  }

  it.each(MORE)(
    'are written to only after a yes to their number, and the consent still counts: %s',
    async (_what, wanted, settings) => {
      const { people, repository, zoe } = await worldWithZoe();
      const input = { ...wanted, displayName: 'Zoë' };
      const asks = { ok: false, reason: 'confirm-more-companies', settings };
      expect(await people.changeSettings(owner, zoe.id, input)).toEqual(asks);
      expect(await repository.find(zoe.id)).toEqual(zoe);

      const confirmed = { ...input, moreCompaniesConfirmed: yesTo(...settings) };
      const changed = personOf(await people.changeSettings(owner, zoe.id, confirmed));
      expect(changed).toEqual({ ...zoe, ...input });
      expect(changed.consent).toBeDefined();
      expect(await repository.find(zoe.id)).toEqual(changed);
      expect(await repository.listConsents(zoe.id)).toHaveLength(1);
    },
  );

  it.each(MORE)('are asked about for a new person too: %s', async (_what, wanted, settings) => {
    const { people, repository } = await world();
    const input = { profile: ZOE, consent: SELF, ...wanted };
    const asks = { ok: false, reason: 'confirm-more-companies', settings };
    expect(await people.add(owner, input)).toEqual(asks);
    expect(await repository.listFor(owner.accountId)).toEqual({ ids: [], leftOut: [] });

    const confirmed = { ...input, moreCompaniesConfirmed: { companies: 31, settings } };
    const added = personOf(await people.add(owner, confirmed));
    expect(added).toMatchObject({ ...wanted, consent: { profileVersion: 1 } });
    expect(await repository.find(added.id)).toEqual(added);
  });

  it('are asked about after the place, which decides how many they are', async () => {
    const { people } = await world();
    const profile = { ...ZOE, place: 'other', country: 'Atlantis' };
    const input = { profile, workContacts: true };
    expect(await people.add(owner, input)).toMatchObject({ reason: 'confirm-place' });
    expect(await people.add(owner, { ...input, placeConfirmed: true })).toMatchObject({
      reason: 'confirm-more-companies',
    });
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '31', undefined, null])(
    'are not confirmed by something that is no number of companies: %s',
    async (companies) => {
      const { people, repository, zoe } = await worldWithZoe();
      const confirmed = { ...yesTo('workContacts'), companies };
      const wrong = { workContacts: true, moreCompaniesConfirmed: confirmed };
      const asks = { reason: 'confirm-more-companies' };
      expect(await people.changeSettings(owner, zoe.id, wrong as SettingsInput)).toMatchObject(
        asks,
      );
      const adding = { ...wrong, profile: BEN } as NewPersonInput;
      expect(await people.add(owner, adding)).toMatchObject(asks);
      expect(await repository.find(zoe.id)).toEqual(zoe);
    },
  );

  it('are not confirmed by a yes to other ones', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    const both = { startingSet: 'all', workContacts: true } as const;
    for (const settings of [['workContacts'], ['startingSet'], []] as const) {
      const input = { ...both, moreCompaniesConfirmed: yesTo(...settings) };
      const asks = {
        ok: false,
        reason: 'confirm-more-companies',
        settings: ['startingSet', 'workContacts'],
      };
      expect(await people.changeSettings(owner, zoe.id, input)).toEqual(asks);
      expect(await people.add(owner, { ...input, profile: BEN })).toEqual(asks);
    }
    expect(await repository.find(zoe.id)).toEqual(zoe);
  });

  it('can be none for now, and are asked about all the same', async () => {
    const { people, zoe } = await worldWithZoe();
    const confirmed = { ...yesTo('workContacts'), companies: 0 };
    const none = { workContacts: true, moreCompaniesConfirmed: confirmed };
    expect(personOf(await people.changeSettings(owner, zoe.id, none)).workContacts).toBe(true);
  });

  it.each(MORE)(
    'need the yes of the owner, and not of a helper: %s',
    async (_what, wanted, settings) => {
      const { people, repository, zoe } = await worldWithZoe();
      const refused = { ok: false, reason: 'only-owner-adds-companies' };
      for (const input of [wanted, { ...wanted, moreCompaniesConfirmed: yesTo(...settings) }]) {
        expect(await people.changeSettings(manager, zoe.id, input)).toEqual(refused);
      }
      expect(await repository.find(zoe.id)).toEqual(zoe);
    },
  );

  it.each([
    ['the owner', owner],
    ['a helper', manager],
  ])('can be left out again without a question, one by one, by %s', async (_who, who) => {
    const { people, zoe } = await zoeWithAll();
    const fewer = personOf(await people.changeSettings(who, zoe.id, { workContacts: false }));
    expect(fewer).toEqual({ ...zoe, workContacts: false });
    const fewest = { startingSet: 'people-search' } as const;
    expect(personOf(await people.changeSettings(who, zoe.id, fewest))).toEqual({
      ...fewer,
      ...fewest,
    });
  });

  it('are asked about only when they are more than before', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    const all = { startingSet: 'all', moreCompaniesConfirmed: yesTo('startingSet') } as const;
    await people.changeSettings(owner, zoe.id, all);
    // The same choice once more, with another one, as a screen that sends all of them does.
    const same = { startingSet: 'all', workContacts: false, displayName: 'Zoë' } as const;
    const saved = personOf(await people.changeSettings(manager, zoe.id, same));
    expect(saved).toEqual({ ...zoe, ...same });
    // Only what is new is named.
    expect(await people.changeSettings(owner, zoe.id, { ...same, workContacts: true })).toEqual({
      ok: false,
      reason: 'confirm-more-companies',
      settings: ['workContacts'],
    });
    expect(await repository.find(zoe.id)).toEqual(saved);
  });

  it('do not come back when somebody else goes back to fewer at the same moment', async () => {
    const { people, repository, zoe } = await zoeWithAll();
    const changeSettings = repository.changeSettings.bind(repository);
    repository.changeSettings = async (personId, ...change) => {
      const fewer = { startingSet: 'people-search', workContacts: false } as const;
      await changeSettings(personId, fewer);
      return changeSettings(personId, ...change);
    };
    const { startingSet, workContacts } = zoe;
    const input = { displayName: 'Zoë', startingSet, workContacts };
    expect(personOf(await people.changeSettings(manager, zoe.id, input))).toMatchObject({
      displayName: 'Zoë',
      startingSet: 'people-search',
      workContacts: false,
    });
  });

  it.each([
    ['people-search sites', { startingSet: 'people-search' }, { workContacts: true }],
    ['no sellers of work contacts', { workContacts: false }, { startingSet: 'all' }],
  ] as const)(
    'are left out as somebody wants it, also when the owner says yes at the same moment: %s',
    async (_what, fewer, other) => {
      const { people, repository, zoe } = await worldWithZoe();
      const changeSettings = repository.changeSettings.bind(repository);
      repository.changeSettings = async (personId, ...change) => {
        await changeSettings(personId, { startingSet: 'all', workContacts: true });
        return changeSettings(personId, ...change);
      };
      // It is so already when the helper asks for it, and no longer when it is saved.
      const saved = personOf(await people.changeSettings(manager, zoe.id, fewer));
      expect(saved).toEqual({ ...zoe, ...fewer, ...other });
    },
  );

  it('need another yes when the details are other ones than on the screen', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    await people.changeProfile(manager, zoe.id, { basedOn: 1, profile: { ...ZOE, city: 'Perth' } });
    const now = await repository.find(zoe.id);
    const input = { workContacts: true, moreCompaniesConfirmed: yesTo('workContacts') };
    expect(await people.changeSettings(owner, zoe.id, input)).toEqual({
      ok: false,
      reason: 'changed-since',
      person: now,
    });
    expect(await repository.find(zoe.id)).toEqual(now);
  });

  it('need another yes when the details change between the look and the save', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    const changeSettings = repository.changeSettings.bind(repository);
    repository.changeSettings = async (personId, ...change) => {
      await repository.changeProfile(personId, 1, { profile: BEN });
      return changeSettings(personId, ...change);
    };
    const input = { workContacts: true, moreCompaniesConfirmed: yesTo('workContacts') };
    expect(await people.changeSettings(owner, zoe.id, input)).toMatchObject({
      reason: 'changed-since',
      person: { profile: BEN, workContacts: false },
    });
    expect(await repository.find(zoe.id)).toMatchObject({ profile: BEN, workContacts: false });
  });

  it('need another yes when another choice is saved between the count and the save', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    const [all, sellers] = await Promise.all([
      people.changeSettings(owner, zoe.id, {
        startingSet: 'all',
        moreCompaniesConfirmed: yesTo('startingSet'),
      }),
      people.changeSettings(owner, zoe.id, {
        workContacts: true,
        moreCompaniesConfirmed: yesTo('workContacts'),
      }),
    ]);
    const now = { ...zoe, startingSet: 'all' };
    expect(all).toEqual({ ok: true, person: now });
    expect(sellers).toEqual({ ok: false, reason: 'changed-since', person: now });
    expect(await repository.find(zoe.id)).toEqual(now);
  });

  it('need a yes that says which details were on the screen', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    // Somebody else moved the person since, so the number on the screen is that of another place.
    await people.changeProfile(manager, zoe.id, { basedOn: 1, profile: ABROAD });
    const now = await repository.find(zoe.id);
    for (const basedOn of [undefined, null, '1', 1.5, Number.NaN]) {
      const confirmed = { ...yesTo('startingSet'), basedOn };
      const input = { startingSet: 'all', moreCompaniesConfirmed: confirmed };
      expect(await people.changeSettings(owner, zoe.id, input as SettingsInput)).toEqual({
        ok: false,
        reason: 'confirm-more-companies',
        settings: ['startingSet'],
      });
    }
    expect(await repository.find(zoe.id)).toEqual(now);
  });

  it.each([
    ['the owner', owner, { consent: SELF }],
    ['a helper', manager, {}],
  ])(
    'are the fewest again after a move by %s, because the yes was to the number of the old place',
    async (_who, who, agreed) => {
      const { people, repository, zoe } = await zoeWithAll();
      const inTown = { basedOn: 1, profile: { ...ZOE, city: 'Perth' }, ...agreed };
      const same = personOf(await people.changeProfile(who, zoe.id, inTown));
      expect(same).toMatchObject({ startingSet: 'all', workContacts: true });

      const abroad = { basedOn: 2, profile: ABROAD, ...agreed };
      const moved = personOf(await people.changeProfile(who, zoe.id, abroad));
      expect(moved).toMatchObject({ profile: ABROAD, ...FEWEST });
      expect(moved.consent !== undefined).toBe('consent' in agreed);

      // A new consent brings nothing back, and neither does the yes from before.
      await people.giveConsent(owner, zoe.id, { basedOn: 3, ...SELF });
      expect(await repository.find(zoe.id)).toMatchObject(FEWEST);
      const again = { startingSet: 'all', workContacts: true } as const;
      expect(await people.changeSettings(owner, zoe.id, again)).toEqual({
        ok: false,
        reason: 'confirm-more-companies',
        settings: ['startingSet', 'workContacts'],
      });
      const old = { ...again, moreCompaniesConfirmed: yesTo('startingSet', 'workContacts') };
      expect(await people.changeSettings(owner, zoe.id, old)).toMatchObject({
        reason: 'changed-since',
      });
      expect(await repository.find(zoe.id)).toMatchObject(FEWEST);
    },
  );

  it('are the fewest again with the first details, because there was no number without a place', async () => {
    const { people, repository } = await world();
    repository.addWithoutProfile(nobody, owner.accountId);
    const confirmed = { ...yesTo(...MORE[2][2]), basedOn: 0 };
    const input = { ...MORE[2][1], moreCompaniesConfirmed: confirmed };
    expect(personOf(await people.changeSettings(owner, nobody, input))).toMatchObject(MORE[2][1]);
    const first = { basedOn: 0, profile: ZOE, consent: SELF };
    expect(personOf(await people.changeProfile(owner, nobody, first))).toMatchObject({
      ...FEWEST,
      consent: { profileVersion: 1 },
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
    expect(await repository.listFor(owner.accountId)).toEqual({ ids: [zoe.id], leftOut: [] });
    expect(await repository.find(zoe.id)).toEqual(zoe);
    const added = await people.add(owner, { profile, placeConfirmed: true });
    expect(personOf(added).profile).toEqual(profile);
  });

  it('refuses settings that it does not know, and does not repeat them', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    for (const [field, value] of [
      ['displayName', ' '],
      ['displayName', ' \u3164\u200b'],
      ['displayName', '\u2800'],
      ['displayName', 'marker\n'],
      ['displayName', 'marker'.repeat(100)],
      ['startingSet', 'marker'],
      ['workContacts', 'marker'],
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
    expect(await repository.listFor(owner.accountId)).toEqual({ ids: [zoe.id], leftOut: [] });
  });

  it('says that a person is gone when they are removed in between', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    repository.find = () => Promise.resolve(undefined);
    const gone = { ok: false, reason: 'no_such_person' };
    expect(await people.find(owner, zoe.id)).toEqual(gone);
    expect(await people.giveConsent(owner, zoe.id, { basedOn: 1, ...SELF })).toEqual(gone);
    expect(await people.changeProfile(owner, zoe.id, { basedOn: 1, profile: ZOE })).toEqual(gone);
    expect(await people.changeSettings(owner, zoe.id, { displayName: 'Zoë' })).toEqual(gone);
    expect(await people.list(owner)).toEqual(NOBODY);
  });
});

describe('[people] the same person twice, by a change of the details', () => {
  /** Zoë with a mistake in her name, and then once more without it. */
  async function twice(): Promise<World & { readonly wrong: Person; readonly right: Person }> {
    const made = await world();
    const mistake = { ...ZOE, name: 'Zoë Exmaple' };
    const wrong = personOf(await made.people.add(owner, { profile: mistake, consent: SELF }));
    const right = personOf(await made.people.add(owner, { profile: ZOE, consent: SELF }));
    made.repository.grant(wrong.id, manager.accountId, 'manage');
    return { ...made, wrong, right };
  }

  it.each([
    ['the same name', ZOE],
    ['other capitals', { ...ZOE, name: 'ZOË EXAMPLE' }],
    ['a character that nobody sees', { ...ZOE, name: 'Zoë\u200b Exam\u2060ple' }],
  ])('is refused, and says who it is: %s', async (_what, profile) => {
    const { people, repository, wrong, right } = await twice();
    const result = await people.changeProfile(owner, wrong.id, {
      basedOn: 1,
      profile,
      consent: SELF,
    });
    expect(result).toEqual({ ok: false, reason: 'already-added', personId: right.id });
    expect(await repository.find(wrong.id)).toEqual(wrong);
    expect(await repository.listConsents(wrong.id)).toHaveLength(1);
  });

  it('[isolation-rule-2] is not checked for a helper, who would learn whom else the owner has', async () => {
    const { people, wrong } = await twice();
    const result = await people.changeProfile(manager, wrong.id, { basedOn: 1, profile: ZOE });
    expect(personOf(result).profile).toEqual(ZOE);
    expect(JSON.stringify(result)).not.toContain('already-added');
  });

  it('[isolation-rule-2] says nothing about people of other accounts, also shared ones', async () => {
    const { people, repository, right } = await twice();
    const ben = personOf(await people.add(manager, { profile: BEN }));
    repository.grant(right.id, manager.accountId, 'manage');
    const result = await people.changeProfile(manager, ben.id, { basedOn: 1, profile: ZOE });
    expect(personOf(result).profile).toEqual(ZOE);
  });

  it('does not compare the people of a helper with the one who is shared with them', async () => {
    const { people, wrong } = await twice();
    await people.add(manager, { profile: BEN });
    const result = await people.changeProfile(manager, wrong.id, { basedOn: 1, profile: BEN });
    expect(personOf(result).profile).toEqual(BEN);
  });

  it('does not lock those who are the same already, so that they can still be corrected', async () => {
    const { people, wrong } = await twice();
    await people.changeProfile(manager, wrong.id, { basedOn: 1, profile: ZOE });
    const moved = { ...ZOE, city: 'Perth' };
    const result = await people.changeProfile(owner, wrong.id, { basedOn: 2, profile: moved });
    expect(personOf(result).profile).toEqual(moved);
  });
});

describe('[people] a person whose record cannot be read', () => {
  /** Zoë, who is damaged, and Ben, both of the owner, and somebody of the helper's own. */
  async function damaged(): Promise<
    World & { readonly zoe: Person; readonly ben: Person; readonly own: Person }
  > {
    const made = await worldWithZoe();
    const ben = personOf(await made.people.add(owner, { profile: BEN }));
    const own = personOf(await made.people.add(manager, { profile: BEN }));
    made.repository.makeUnreadable(made.zoe.id);
    return { ...made, ben, own };
  }
  const unreadable = { ok: false, reason: 'unreadable' };

  it('hides nobody else, and is named', async () => {
    const { people, zoe, ben, own } = await damaged();
    expect(await people.list(owner)).toEqual({ people: [ben], unreadable: [zoe.id] });
    expect(await people.list(manager)).toEqual({ people: [own], unreadable: [zoe.id] });
    expect(await people.list(viewer)).toEqual({ people: [], unreadable: [zoe.id] });
    expect(await people.list(stranger)).toEqual(NOBODY);
    expect(await people.find(owner, zoe.id)).toEqual(unreadable);
    expect(await people.find(stranger, zoe.id)).toEqual({ ok: false, reason: 'no_access' });
  });

  it('is in the log once, with the column and the kind of failure, and no value', async () => {
    const { people, repository, logger, zoe } = await damaged();
    for (const who of [owner, manager, owner]) await people.list(who);
    await people.find(owner, zoe.id);
    const entry = {
      level: 'error',
      message: expect.stringContaining('cannot be read') as string,
      fields: {
        personId: zoe.id,
        column: 'person.other_emails',
        error: 'UnreadablePersonError',
        code: 'UNREADABLE_VALUE',
      },
    };
    expect(logger.entries).toEqual([entry]);
    expect(logger.contains('Zoë')).toBe(false);

    // Once it was fine again, the next damage is another failure.
    await people.changeProfile(owner, zoe.id, { basedOn: 0, profile: ZOE });
    repository.makeUnreadable(zoe.id);
    await people.list(owner);
    expect(logger.entries).toEqual([entry, entry]);
  });

  it('is in the log again when something else is damaged as well', async () => {
    const { people, repository, logger, zoe } = await worldWithZoe();
    for (const column of ['person.reply_only', 'person.reply_only', 'consent.given_at']) {
      repository.find = () => Promise.reject(new UnreadablePersonError(zoe.id, column));
      await people.list(owner);
      await people.list(owner);
    }
    expect(logger.entries).toMatchObject([
      { fields: { column: 'person.reply_only' } },
      { fields: { column: 'consent.given_at' } },
    ]);
  });

  it('names the class of the error that the database gave', async () => {
    const { people, repository, logger, zoe } = await worldWithZoe();
    const cause = Object.assign(new RangeError('marker'), { code: 'DAMAGED' });
    repository.find = () =>
      Promise.reject(new UnreadablePersonError(zoe.id, 'consent.given_at', { cause }));
    await people.list(owner);
    expect(logger.entries).toMatchObject([
      { fields: { column: 'consent.given_at', error: 'RangeError', code: 'DAMAGED' } },
    ]);
    expect(logger.contains('marker')).toBe(false);
  });

  it('is in the log as well when they are left out, because nobody can tell who may see them', async () => {
    const { people, repository, logger, zoe } = await worldWithZoe();
    const listed = repository.listFor.bind(repository);
    let leftOut: readonly string[] = [];
    repository.listFor = async (accountId) => ({ ...(await listed(accountId)), leftOut });
    const entry = (count: number, column: string): unknown => ({
      level: 'error',
      message: expect.stringContaining('cannot be read') as string,
      fields: { people: count, column },
    });
    const expected: unknown[] = [];
    for (const [columns, added] of [
      [[], []],
      [['person.id'], [entry(1, 'person.id')]],
      [['person.id'], []],
      [['person.id', 'person.id'], [entry(2, 'person.id')]],
      [
        ['person_access.rights', 'person.id', 'person.id'],
        [entry(3, 'person.id, person_access.rights')],
      ],
      [['person.id', 'person.id', 'person_access.rights'], []],
      [[], []],
      // Once it was fine again, the next damage is another failure, also when it is the same.
      [
        ['person.id', 'person.id', 'person_access.rights'],
        [entry(3, 'person.id, person_access.rights')],
      ],
    ] as const) {
      leftOut = columns;
      for (let times = 0; times < 2; times += 1) {
        expect(await people.list(owner)).toEqual({ people: [zoe], unreadable: [] });
      }
      expected.push(...added);
      expect(logger.entries).toEqual(expected);
    }
  });

  it('is something else than a database that does not answer, which fails the whole list', async () => {
    const { people, repository, logger } = await damaged();
    const gone = new Error('The connection is gone');
    repository.find = () => Promise.reject(gone);
    await expect(people.list(owner)).rejects.toBe(gone);
    // Whoever called handles it, and leaves the entry.
    expect(logger.entries).toEqual([]);
  });

  it('is repaired when the details are entered again, and then takes a new consent', async () => {
    const { people, repository, folders, zoe, ben } = await damaged();
    folders.writeLetters(zoe.id, 'letters');
    const profile = { ...ZOE, city: 'Perth' };
    const input = { basedOn: 0, profile };
    // Not in the same step: nothing says when the empty form was opened.
    const both = { ...input, consent: SELF };
    expect(await people.changeProfile(owner, zoe.id, both)).toEqual(unreadable);
    const entered = personOf(await people.changeProfile(owner, zoe.id, input));
    expect(entered).toMatchObject({ profile, profileVersion: 2, consent: undefined });
    const repaired = personOf(await people.giveConsent(owner, zoe.id, { basedOn: 2, ...SELF }));
    expect(repaired).toEqual({
      isSetUp: false,
      sendsByHand: false,
      id: zoe.id,
      displayName: ZOE.name,
      startingSet: 'people-search',
      workContacts: false,
      reviewMode: 'every_batch',
      profile,
      profileVersion: 2,
      consent: { ...zoe.consent, profileVersion: 2 },
    });
    expect(await people.list(owner)).toEqual({ people: [repaired, ben], unreadable: [] });
    expect(await repository.listConsents(zoe.id)).toEqual([zoe.consent, repaired.consent]);
    expect(await repository.findOwner(zoe.id)).toBe(owner.accountId);
    expect(folders.readLetters(zoe.id)).toBe('letters');
  });

  it('counts no earlier consent after the repair, also when the details are the same', async () => {
    const { people, zoe } = await damaged();
    const repaired = await people.changeProfile(owner, zoe.id, { basedOn: 1, profile: ZOE });
    expect(personOf(repaired)).toMatchObject({ profile: ZOE, consent: undefined });
  });

  it('can be repaired by a helper who may change them, and by nobody else', async () => {
    const { people, repository, zoe } = await damaged();
    const input = { basedOn: 0, profile: ZOE };
    for (const [who, reason] of [
      [viewer, 'insufficient_right'],
      [stranger, 'no_access'],
      [admin, 'no_access'],
    ] as const) {
      expect(await people.changeProfile(who, zoe.id, input)).toEqual({ ok: false, reason });
    }
    await expect(repository.find(zoe.id)).rejects.toThrow(UnreadablePersonError);
    expect(await people.changeProfile(manager, zoe.id, input)).toMatchObject({ ok: true });
  });

  it('is asked the same questions as anybody else before the repair', async () => {
    const { people, repository, zoe, ben } = await damaged();
    const save = (profile: unknown): Promise<PersonResult> =>
      people.changeProfile(owner, zoe.id, { basedOn: 0, profile });
    expect(await save({ ...ZOE, name: '' })).toMatchObject({ reason: 'invalid' });
    expect(await save({ ...ZOE, country: 'Atlantis', place: 'other' })).toMatchObject({
      reason: 'confirm-place',
    });
    expect(await save(BEN)).toEqual({ ok: false, reason: 'already-added', personId: ben.id });
    await expect(repository.find(zoe.id)).rejects.toThrow(UnreadablePersonError);
  });

  it('is not repaired twice: the second one sees what the first one entered', async () => {
    const { people, repository, zoe } = await damaged();
    const replace = repository.replaceUnreadable.bind(repository);
    repository.replaceUnreadable = async (personId, change) => {
      await replace(personId, { profile: { ...ZOE, city: 'Perth' } });
      return replace(personId, change);
    };
    const result = await people.changeProfile(owner, zoe.id, { basedOn: 0, profile: ZOE });
    expect(result).toMatchObject({
      reason: 'changed-since',
      person: { profile: { city: 'Perth' }, profileVersion: 2 },
    });
  });

  it('takes no consent and no setting before the repair', async () => {
    const { people, repository, zoe } = await damaged();
    const change = { displayName: 'Marker' };
    let saved = 0;
    repository.changeSettings = () => Promise.resolve((saved += 1) > 0);
    expect(await people.giveConsent(owner, zoe.id, { basedOn: 1, ...SELF })).toEqual(unreadable);
    expect(await people.changeSettings(owner, zoe.id, change)).toEqual(unreadable);
    // Nothing is sent for them now, and the repair needs a new consent.
    expect(await people.takeBackConsent(owner, zoe.id)).toEqual(unreadable);
    expect(await repository.listConsents(zoe.id)).toHaveLength(1);
    expect(saved).toBe(0);
  });

  it('says so when only an earlier consent cannot be read', async () => {
    const { people, repository, logger, zoe } = await worldWithZoe();
    repository.listConsents = (personId) =>
      Promise.reject(new UnreadablePersonError(personId, 'consent.given_at'));
    expect(await people.listConsents(owner, zoe.id)).toEqual(unreadable);
    expect(await people.find(owner, zoe.id)).toMatchObject({ ok: true });
    expect(await people.listConsents(owner, zoe.id)).toEqual(unreadable);
    expect(logger.entries).toMatchObject([{ fields: { column: 'consent.given_at' } }]);
  });
});

describe('[onboarding] a person without a town or city', () => {
  const { city: _, ...withoutTown } = BEN;
  const refused = {
    ok: false,
    reason: 'invalid',
    problems: [
      {
        field: 'city',
        message: 'Town or city: Enter your town or city. The letters state it.',
      },
    ],
  };

  /** Saved before the town was needed. */
  async function worldWithBen(): Promise<World & { readonly ben: Person }> {
    const made = await world();
    const { people, repository, folders } = made;
    const id = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000077');
    await repository.add({
      id,
      owner: owner.accountId,
      displayName: 'Ben',
      startingSet: 'people-search',
      workContacts: false,
      reviewMode: 'every_batch',
      profile: withoutTown,
      consent: undefined,
    });
    await folders.create(id);
    return { ...made, ben: personOf(await people.find(owner, id)) };
  }

  it('cannot be added', async () => {
    const { people, repository } = await world();
    expect(await people.add(owner, { profile: withoutTown, consent: SELF })).toEqual(refused);
    expect(await repository.listFor(owner.accountId)).toEqual({ ids: [], leftOut: [] });
  });

  it('stays usable when they are there already: consent and settings need no town', async () => {
    const { people, ben } = await worldWithBen();
    expect(ben.profile).toEqual(withoutTown);
    expect(await people.list(owner)).toEqual({ people: [ben], unreadable: [] });
    const agreed = await people.giveConsent(owner, ben.id, { basedOn: 1, ...SELF });
    expect(personOf(agreed).consent).toMatchObject({ profileVersion: 1 });
    const renamed = await people.changeSettings(owner, ben.id, { displayName: 'Dad' });
    expect(personOf(renamed)).toMatchObject({ displayName: 'Dad', profile: withoutTown });
    expect(personOf(renamed).consent).toEqual(personOf(agreed).consent);
  });

  it('is asked for it the next time that somebody saves the details, and nothing changes until then', async () => {
    const { people, ben } = await worldWithBen();
    const renamed = { ...withoutTown, name: 'Ben Newname' };
    for (const profile of [withoutTown, renamed]) {
      expect(await people.changeProfile(owner, ben.id, { basedOn: 1, profile })).toEqual(refused);
    }
    expect(personOf(await people.find(owner, ben.id))).toEqual(ben);
    const saved = await people.changeProfile(owner, ben.id, { basedOn: 1, profile: BEN });
    expect(personOf(saved)).toMatchObject({ profile: BEN, profileVersion: 2 });
  });
});

describe('[status-labels] the choice of companies in what a person reads', () => {
  it('is called as on the screen that they are on', async () => {
    const { people, zoe } = await worldWithZoe();
    const wrong = { startingSet: 'marker' } as unknown as SettingsInput;
    const says = (name: string): object => ({
      problems: [{ message: `${name}: Choose people-search sites only, or all companies.` }],
    });
    const adding = { profile: BEN, ...wrong } as NewPersonInput;
    expect(await people.add(owner, adding)).toMatchObject(says('Which companies'));
    expect(await people.changeSettings(owner, zoe.id, wrong)).toMatchObject(
      says('Who gets a letter'),
    );
  });
});

describe('[audit-trail] what is written down about a person', () => {
  /** What was written since, without the ids of the entries. */
  const written = ({ audit }: World) => audit.written.splice(0).map(({ id: _, ...entry }) => entry);
  const by = (who: Actor, personId: PersonId) => ({ personId, accountId: who.accountId });

  it('has each change once, with who made it', async () => {
    const made = await worldWithZoe();
    const { people, zoe } = made;
    const [mine, theirs] = [by(owner, zoe.id), by(manager, zoe.id)];
    expect(written(made)).toEqual([
      { ...mine, action: 'person-added', details: {} },
      { ...mine, action: 'consent-given', details: {} },
    ]);
    await people.changeProfile(manager, zoe.id, { basedOn: 1, profile: { ...ZOE, city: 'Perth' } });
    expect(written(made)).toEqual([{ ...theirs, action: 'profile-changed', details: {} }]);
    await people.giveConsent(owner, zoe.id, { basedOn: 2, ...SELF });
    expect(written(made)).toEqual([{ ...mine, action: 'consent-given', details: {} }]);
    await people.takeBackConsent(owner, zoe.id);
    expect(written(made)).toEqual([{ ...mine, action: 'consent-taken-back', details: {} }]);
    const again = { basedOn: 3, profile: { ...ZOE, city: 'Hobart' }, consent: SELF };
    await people.changeProfile(owner, zoe.id, again);
    expect(written(made).map(({ action }) => action)).toEqual(['profile-changed', 'consent-given']);
  });

  it('has nothing about what was not changed', async () => {
    const made = await worldWithZoe();
    const { people, zoe } = made;
    written(made);
    // The same details, a version from before, nothing to take back, no yes, and no right.
    await people.changeProfile(owner, zoe.id, { basedOn: 1, profile: ZOE });
    await people.changeProfile(owner, zoe.id, { basedOn: 0, profile: { ...ZOE, city: 'Perth' } });
    await people.giveConsent(owner, zoe.id, { basedOn: 0, ...SELF });
    await people.changeSettings(owner, zoe.id, { startingSet: 'all' });
    await people.changeSettings(owner, zoe.id, { displayName: 'Mum' });
    await people.changeProfile(viewer, zoe.id, { basedOn: 1, profile: BEN });
    await people.takeBackConsent(stranger, zoe.id);
    await people.add(owner, { profile: { ...ZOE, city: 'Perth' } });
    expect(written(made)).toEqual([]);
    await people.takeBackConsent(owner, zoe.id);
    await people.takeBackConsent(owner, zoe.id);
    expect(written(made)).toHaveLength(1);
  });

  it('has the yes to more companies with its number, and that a move ended it', async () => {
    const made = await worldWithZoe();
    const { people, zoe } = made;
    written(made);
    const yes = {
      settings: ['startingSet'],
      companies: 707,
      basedOn: 1,
      countedFrom: FEWEST_COMPANIES,
    } as const;
    const wanted = { startingSet: 'all', moreCompaniesConfirmed: yes } as const;
    await people.changeSettings(owner, zoe.id, {
      ...wanted,
      moreCompaniesConfirmed: { ...yes, basedOn: 0 },
    });
    expect(written(made)).toEqual([]);
    await people.changeSettings(owner, zoe.id, wanted);
    expect(written(made)).toEqual([
      {
        ...by(owner, zoe.id),
        action: 'more-companies-agreed',
        details: { startingSet: 'all', workContacts: false, companies: 707 },
      },
    ]);
    // Another town in the same place changes nothing about it.
    await people.changeProfile(manager, zoe.id, { basedOn: 1, profile: { ...ZOE, city: 'Perth' } });
    expect(written(made).map(({ action }) => action)).toEqual(['profile-changed']);
    await people.changeProfile(manager, zoe.id, { basedOn: 2, profile: BEN });
    expect(written(made)).toEqual([
      { ...by(manager, zoe.id), action: 'profile-changed', details: {} },
      { ...by(manager, zoe.id), action: 'companies-back-to-fewest', details: {} },
    ]);
  });

  it('has the yes that comes with a new person', async () => {
    const made = await world();
    const { id } = personOf(
      await made.people.add(owner, {
        profile: ZOE,
        workContacts: true,
        moreCompaniesConfirmed: { settings: ['workContacts'], companies: 0 },
      }),
    );
    expect(written(made)).toEqual([
      { ...by(owner, id), action: 'person-added', details: {} },
      {
        ...by(owner, id),
        action: 'more-companies-agreed',
        details: { startingSet: 'people-search', workContacts: true, companies: 0 },
      },
    ]);
  });

  it('has nobody who was taken back, because there was no folder for them', async () => {
    const made = await world();
    made.folders.mounted = false;
    expect(await made.people.add(owner, { profile: ZOE })).toMatchObject({
      reason: 'folder-failed',
    });
    expect(written(made)).toEqual([]);
  });

  it('does not make a change fail that was saved, and says in the log what is missing', async () => {
    const { people, repository, audit, logger, zoe } = await worldWithZoe();
    audit.failure = new Error(`insert into audit_event: ${ZOE.email}`);
    const change = { basedOn: 1, profile: { ...ZOE, city: 'Perth' } };
    expect(await people.changeProfile(owner, zoe.id, change)).toMatchObject({ ok: true });
    expect((await repository.find(zoe.id))?.profile?.city).toBe('Perth');
    expect(logger.entries).toEqual([
      expect.objectContaining({
        level: 'error',
        fields: {
          error: 'Error',
          action: 'profile-changed',
          accountId: owner.accountId,
          personId: zoe.id,
        },
      }),
    ]);
    expect(JSON.stringify(logger.entries)).not.toMatch(/example|Perth/i);
  });
});

describe('[people] what a person has to be told after the details were saved', () => {
  const [perth, uk] = [{ ...ZOE, city: 'Perth' }, BEN];
  const yes = {
    settings: ['startingSet', 'workContacts'],
    companies: 715,
    basedOn: 1,
    countedFrom: FEWEST_COMPANIES,
  } as const;

  it('is that somebody has to agree again, when a consent counted before', async () => {
    const { people, zoe } = await worldWithZoe();
    const told = async (input: Parameters<People['changeProfile']>[2]) => {
      const result = await people.changeProfile(owner, zoe.id, input);
      return result.ok && [result.mustAgreeAgain, result.backToFewest];
    };
    expect(await told({ basedOn: 1, profile: ZOE })).toEqual([false, []]);
    expect(await told({ basedOn: 1, profile: perth })).toEqual([true, []]);
    // None counted before this one.
    expect(await told({ basedOn: 2, profile: ZOE })).toEqual([false, []]);
    expect(await told({ basedOn: 3, profile: perth, consent: SELF })).toEqual([false, []]);
  });

  it('is which choices went back after a move, whoever moved them', async () => {
    const { people, zoe } = await worldWithZoe();
    const most = { startingSet: 'all', workContacts: true } as const;
    await people.changeSettings(owner, zoe.id, { ...most, moreCompaniesConfirmed: yes });
    expect(await people.changeProfile(manager, zoe.id, { basedOn: 1, profile: uk })).toMatchObject({
      ok: true,
      mustAgreeAgain: true,
      backToFewest: ['startingSet', 'workContacts'],
      person: { startingSet: 'people-search', workContacts: false },
    });
  });

  it('is that somebody has to agree again, when nobody can tell whether anybody had', async () => {
    const { people, repository, zoe } = await worldWithZoe();
    repository.makeUnreadable(zoe.id);
    expect(await people.changeProfile(owner, zoe.id, { basedOn: 0, profile: ZOE })).toMatchObject({
      ok: true,
      mustAgreeAgain: true,
      backToFewest: [],
    });
  });
});
