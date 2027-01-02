import { UnreadablePersonError, asAccountId, asPersonId } from '@unlisted/core';
import type {
  AccessRepository,
  AccountId,
  KnownPeople,
  NewConsent,
  NewPerson,
  Person,
  PersonId,
  PersonProfile,
  PersonRepository,
  PersonRight,
} from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation. All of it works on the same people. */
export interface PersonRepositoryHarness {
  readonly repository: PersonRepository;
  readonly known: KnownPeople;
  readonly access: AccessRepository;
  grant(personId: PersonId, accountId: AccountId, right: PersonRight): Promise<void>;
  removeAccount(accountId: AccountId): Promise<void>;
  /** Damages the stored details of a person, so that nobody can read them any more. */
  damage(personId: PersonId): Promise<void>;
  close(): Promise<void>;
}

const owner = asAccountId('account-owner');
const helper = asAccountId('account-helper');
const stranger = asAccountId('account-stranger');
/** What the suite uses. A harness with real foreign keys creates these first. */
export const CONTRACT_ACCOUNTS: readonly AccountId[] = [owner, helper, stranger];

export const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
export const ben = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
const cleo = asPersonId('b52e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 29, 1, minute, 2, 345));

const ANN: PersonProfile = {
  name: 'Ann Example',
  email: 'requests@example.org',
  otherEmails: ['ann@example.net', 'ann.example@example.com'],
  replyOnly: true,
  city: 'Hobart',
  region: 'Tasmania',
  country: 'Australia',
  place: 'australia',
};
const BEN: PersonProfile = {
  name: 'Ben Example',
  email: 'ben@example.org',
  country: 'Canada',
  place: 'canada_other',
};

const FEWEST = { startingSet: 'people-search', workContacts: false } as const;

export const consentBy = (givenBy: AccountId, more: Partial<NewConsent> = {}): NewConsent => ({
  givenBy,
  givenAt: at(1),
  givenFor: 'self',
  wording: 'I agree that letters are sent in my name.\n\nThis is my own request.',
  ...more,
});

export function newPerson(id: PersonId, more: Partial<NewPerson> = {}): NewPerson {
  return {
    id,
    owner,
    displayName: 'Mum',
    startingSet: 'people-search',
    workContacts: false,
    reviewMode: 'every_batch',
    profile: id === ben ? BEN : ANN,
    consent: undefined,
    ...more,
  };
}

/** The behaviour every `PersonRepository` must have, whether a fake or a real database. */
export function describePersonRepositoryContract(
  implementation: string,
  createHarness: () => Promise<PersonRepositoryHarness>,
): void {
  describe(`[people] PersonRepository contract: ${implementation}`, () => {
    let harness: PersonRepositoryHarness;
    let people: PersonRepository;

    beforeEach(async () => {
      harness = await createHarness();
      people = harness.repository;
    });

    afterEach(async () => {
      await harness.close();
    });

    const found = async (personId: PersonId): Promise<Person> => {
      const person = await people.find(personId);
      if (person === undefined) throw new Error('The person is not there');
      return person;
    };

    describe('adding a person', () => {
      it('returns the person as they were added, with their consent', async () => {
        const consent = consentBy(owner, { givenFor: 'guardian' });
        const settings = { startingSet: 'all', workContacts: true } as const;
        expect(await people.add(newPerson(ann, { ...settings, consent }))).toBe(ann);
        expect(await people.find(ann)).toEqual({
          id: ann,
          displayName: 'Mum',
          ...settings,
          reviewMode: 'every_batch',
          profile: ANN,
          profileVersion: 1,
          consent: { ...consent, profileVersion: 1 },
          isSetUp: false,
          sendsByHand: false,
        });
        expect(await harness.access.findOwner(ann)).toBe(owner);
      });

      it('keeps a short profile as it is, and has no consent when none was given', async () => {
        await people.add(newPerson(ben));
        const person = await found(ben);
        expect(person.profile).toEqual(BEN);
        expect(person).toMatchObject({ profileVersion: 1, consent: undefined });
        expect(await people.listConsents(ben)).toEqual([]);
      });

      it('does not find somebody who was never added', async () => {
        await people.add(newPerson(ann, { consent: consentBy(owner) }));
        expect(await people.find(ben)).toBeUndefined();
        expect(await people.listConsents(ben)).toEqual([]);
      });

      it('refuses an id that is taken, and leaves the person who has it alone', async () => {
        await people.add(newPerson(ann, { consent: consentBy(owner) }));
        const before = await people.find(ann);
        const other = newPerson(ann, {
          owner: stranger,
          profile: BEN,
          consent: consentBy(stranger, { wording: 'another text' }),
        });
        await expect(people.add(other)).rejects.toThrow();
        expect(await people.find(ann)).toEqual(before);
        expect(await people.listConsents(ann)).toHaveLength(1);
        expect(await harness.access.findOwner(ann)).toBe(owner);
      });

      it('does not add the same person of an account twice, and says who it is', async () => {
        await people.add(newPerson(ann, { consent: consentBy(owner) }));
        const before = await people.find(ann);
        const again = newPerson(ben, {
          displayName: 'Somebody else',
          profile: { ...ANN, name: 'ANN EXAMPLE', email: 'Requests@Example.org', city: 'Perth' },
          consent: consentBy(owner, { wording: 'another text' }),
        });
        expect(await people.add(again)).toBe(ann);
        expect(await people.find(ann)).toEqual(before);
        expect(await people.find(ben)).toBeUndefined();
        expect(await people.listConsents(ann)).toHaveLength(1);
      });

      it.each([
        ['another name', { name: 'Ann Example Junior' }],
        ['another address', { email: 'ann@example.org' }],
      ])('adds somebody with %s as another person', async (_what, change) => {
        await people.add(newPerson(ann));
        expect(await people.add(newPerson(ben, { profile: { ...ANN, ...change } }))).toBe(ben);
        expect(await people.listFor(owner)).toEqual({ ids: [ann, ben], leftOut: [] });
      });

      it('says nothing of the same person in another account', async () => {
        await people.add(newPerson(ann));
        expect(await people.add(newPerson(ben, { owner: stranger, profile: ANN }))).toBe(ben);
        expect(await people.listFor(stranger)).toEqual({ ids: [ben], leftOut: [] });
        expect(await people.listFor(owner)).toEqual({ ids: [ann], leftOut: [] });
      });

      it('adds two people at once', async () => {
        const added = await Promise.all([people.add(newPerson(ann)), people.add(newPerson(ben))]);
        expect(added).toEqual([ann, ben]);
        expect((await found(ann)).profile).toEqual(ANN);
        expect((await found(ben)).profile).toEqual(BEN);
      });

      it('adds the same person once when it is asked twice at once', async () => {
        const [one, two] = await Promise.all([
          people.add(newPerson(ann)),
          people.add(newPerson(ben, { profile: ANN })),
        ]);
        expect(one).toBe(two);
        expect(await people.listFor(owner)).toEqual({ ids: [one], leftOut: [] });
      });
    });

    describe('with two people', () => {
      beforeEach(async () => {
        await people.add(newPerson(ann, { consent: consentBy(owner) }));
        await people.add(
          newPerson(ben, { displayName: 'Ben', consent: consentBy(owner, { wording: 'For Ben' }) }),
        );
      });

      it('[isolation-rule-2] lists whom the account owns or was given a right to, and nobody else', async () => {
        await people.add(newPerson(cleo, { owner: helper, profile: { ...BEN, name: 'Cleo' } }));
        await harness.grant(ben, helper, 'view');
        expect(await people.listFor(owner)).toEqual({ ids: [ann, ben], leftOut: [] });
        expect(await people.listFor(helper)).toEqual({ ids: [ben, cleo], leftOut: [] });
        expect(await people.listFor(stranger)).toEqual({ ids: [], leftOut: [] });
        expect(await people.listFor(asAccountId('account-unknown'))).toEqual({
          ids: [],
          leftOut: [],
        });
      });

      it('lists a person once whose owner was also given a right', async () => {
        await harness.grant(ann, owner, 'manage');
        expect(await people.listFor(owner)).toEqual({ ids: [ann, ben], leftOut: [] });
      });

      it('[isolation-rule-2] never touches or shows another person', async () => {
        const before = await people.find(ben);
        await people.changeProfile(ann, 1, {
          profile: { ...ANN, city: 'Perth' },
          consent: consentBy(helper),
        });
        const settings = { displayName: 'Ann', startingSet: 'all', workContacts: true } as const;
        await people.changeSettings(ann, settings);
        await people.addConsent(ann, 2, consentBy(helper, { wording: 'Again' }));
        await people.takeBackConsent(ann, { by: helper, at: at(3) });
        expect(await people.find(ben)).toEqual(before);
        expect(before?.consent?.wording).toBe('For Ben');
        expect(await people.listConsents(ben)).toHaveLength(1);
        expect(await people.removeWithoutFolder(ann)).toBe(true);
        expect(await people.find(ben)).toEqual(before);
        expect(await people.listConsents(ben)).toHaveLength(1);
      });

      it('replaces the whole profile, and what is left out is gone', async () => {
        const short: PersonProfile = {
          name: 'Ann Newname',
          email: 'ann@example.org',
          place: 'australia',
        };
        expect(await people.changeProfile(ann, 1, { profile: short })).toBe('saved');
        expect(await found(ann)).toMatchObject({ profileVersion: 2, displayName: 'Mum' });
        expect((await found(ann)).profile).toEqual(short);
        expect(await people.changeProfile(ann, 2, { profile: ANN })).toBe('saved');
        expect((await found(ann)).profile).toEqual(ANN);
        expect((await found(ann)).profileVersion).toBe(3);
      });

      it.each<[string, Partial<PersonProfile>]>([
        ['name', { name: 'Ann Newname' }],
        ['email', { email: 'ann@example.org' }],
        ['otherEmails', { otherEmails: ['ann@example.net'] }],
        ['replyOnly', { replyOnly: false }],
        ['city', { city: 'Perth' }],
        ['region', { region: 'Victoria' }],
        ['country', { country: 'New Zealand' }],
        ['place', { place: 'other' }],
      ])(
        '[consent] saves a change of only %s, and counts no consent to the old one',
        async (_field, change) => {
          const { replyOnly, ...rest } = { ...ANN, ...change };
          const profile = replyOnly ? { ...rest, replyOnly } : rest;
          expect(await people.changeProfile(ann, 1, { profile })).toBe('saved');
          const person = await found(ann);
          expect(person.profile).toEqual(profile);
          expect(person).toMatchObject({ profileVersion: 2, consent: undefined });
        },
      );

      it('[consent] counts no earlier consent after a change of the profile, and keeps it', async () => {
        const [first] = await people.listConsents(ann);
        expect(first).toMatchObject({ givenBy: owner, givenAt: at(1), profileVersion: 1 });
        await people.changeProfile(ann, 1, { profile: { ...ANN, city: 'Perth' } });
        expect((await found(ann)).consent).toBeUndefined();
        expect(await people.listConsents(ann)).toEqual([first]);

        // Not even when the old details come back: nobody was asked again.
        await people.changeProfile(ann, 2, { profile: ANN });
        expect((await found(ann)).consent).toBeUndefined();
        expect(await people.listConsents(ann)).toEqual([first]);
      });

      it('[consent] counts the consent that comes with a new profile', async () => {
        const consent = consentBy(helper, { givenAt: at(5), givenFor: 'guardian' });
        expect(
          await people.changeProfile(ann, 1, { profile: { ...ANN, city: 'Perth' }, consent }),
        ).toBe('saved');
        expect((await found(ann)).consent).toEqual({ ...consent, profileVersion: 2 });
        expect((await people.listConsents(ann)).map((each) => each.givenBy)).toEqual([
          owner,
          helper,
        ]);
      });

      it('changes nothing when the profile is another one by now', async () => {
        await people.changeProfile(ann, 1, { profile: { ...ANN, city: 'Perth' } });
        const before = await people.find(ann);
        const late = { ...ANN, city: 'Darwin' };
        for (const basedOn of [1, 3, 0]) {
          expect(
            await people.changeProfile(ann, basedOn, { profile: late, consent: consentBy(helper) }),
          ).toBe('not-current');
          expect(await people.addConsent(ann, basedOn, consentBy(helper))).toBe(false);
        }
        expect(await people.find(ann)).toEqual(before);
        expect(await people.listConsents(ann)).toHaveLength(1);
      });

      it('changes nothing for somebody who is not there', async () => {
        expect(
          await people.changeProfile(cleo, 1, { profile: ANN, consent: consentBy(owner) }),
        ).toBe('not-current');
        expect(await people.changeProfile(cleo, 0, { profile: ANN })).toBe('not-current');
        expect(await people.changeSettings(cleo, { displayName: 'Cleo' })).toBe(false);
        expect(await people.changeSettings(cleo, {})).toBe(false);
        expect(await people.changeSettings(cleo, { workContacts: true }, 0)).toBe(false);
        expect(await people.addConsent(cleo, 1, consentBy(owner))).toBe(false);
        expect(await people.takeBackConsent(cleo, { by: owner, at: at(3) })).toBe(false);
        expect(await people.find(cleo)).toBeUndefined();
        expect(await people.listConsents(cleo)).toEqual([]);
        expect(await people.listFor(owner)).toEqual({ ids: [ann, ben], leftOut: [] });
      });

      it('gives a display name that was the old name the new one, and leaves any other alone', async () => {
        await people.changeSettings(ben, { displayName: 'Ben Example' });
        await people.changeProfile(ben, 1, { profile: { ...BEN, name: 'Bea Example' } });
        expect((await found(ben)).displayName).toBe('Bea Example');
        await people.changeProfile(ann, 1, { profile: { ...ANN, name: 'Bea Example' } });
        expect((await found(ann)).displayName).toBe('Mum');
      });

      it('does not make two people of the owner the same, and says who it is', async () => {
        const before = await people.find(ben);
        const same = { ...ANN, name: 'ANN EXAMPLE', city: 'Perth' };
        const change = { profile: same, consent: consentBy(owner), owner };
        expect(await people.changeProfile(ben, 1, change)).toEqual({ sameAs: ann });
        expect(await people.find(ben)).toEqual(before);
        expect(await people.listConsents(ben)).toHaveLength(1);
        // Their own details are no reason to refuse.
        const own = { ...ANN, city: 'Perth' };
        expect(await people.changeProfile(ann, 1, { profile: own, owner })).toBe('saved');
      });

      it('[isolation-rule-2] compares nobody when somebody else than the owner makes the change', async () => {
        await people.add(newPerson(cleo, { owner: helper, profile: { ...BEN, name: 'Cleo' } }));
        await harness.grant(ann, helper, 'manage');
        expect(await people.changeProfile(cleo, 1, { profile: ANN, owner: helper })).toBe('saved');
        expect(await people.changeProfile(ben, 1, { profile: ANN })).toBe('saved');
        // They are the same now. The owner can still correct either of them.
        const moved = { ...ANN, city: 'Perth' };
        expect(await people.changeProfile(ben, 2, { profile: moved, owner })).toBe('saved');
      });

      it('makes two people the same in neither of two changes at once', async () => {
        const profile = { ...ANN, name: 'Bea Example' };
        const saved = await Promise.all([
          people.changeProfile(ann, 1, { profile, owner }),
          people.changeProfile(ben, 1, { profile, owner }),
        ]);
        const [first, second] = saved[0] === 'saved' ? [ann, saved[1]] : [ben, saved[0]];
        expect(saved).toContain('saved');
        expect(second).toEqual({ sameAs: first });
      });

      it('changes only the settings that are given, and no consent is needed for that', async () => {
        const before = await found(ann);
        expect(await people.changeSettings(ann, { startingSet: 'all' })).toBe(true);
        expect(await people.find(ann)).toEqual({ ...before, startingSet: 'all' });
        expect(await people.changeSettings(ann, { displayName: 'Ann' })).toBe(true);
        expect(await people.changeSettings(ann, { reviewMode: 'every_batch' })).toBe(true);
        expect(await people.changeSettings(ann, {})).toBe(true);
        const after = { ...before, startingSet: 'all', displayName: 'Ann' };
        expect(await people.find(ann)).toEqual(after);
      });

      it('[profile] puts the person in another place without a new version, and keeps all else', async () => {
        await people.changeSettings(ann, { startingSet: 'all', workContacts: true });
        const [before, other] = [await found(ann), await found(ben)];
        expect(before.consent).toBeDefined();
        expect(await people.putInPlace(ann, before.profileVersion, 'tasmania')).toBe(true);
        expect(await people.find(ann)).toEqual({
          ...before,
          profile: { ...before.profile, place: 'tasmania' },
        });
        expect(await people.find(ben)).toEqual(other);
        expect(await people.listConsents(ann)).toHaveLength(1);
      });

      it('[profile] puts nobody in another place whose details changed since, or who is not there', async () => {
        await people.changeProfile(ann, 1, { profile: { ...ANN, place: 'other' } });
        const after = await people.find(ann);
        expect(await people.putInPlace(ann, 1, 'tasmania')).toBe(false);
        expect(await people.find(ann)).toEqual(after);
        expect(await people.putInPlace(cleo, 1, 'tasmania')).toBe(false);
        expect(await people.putInPlace(cleo, 0, 'tasmania')).toBe(false);
        expect(await people.find(cleo)).toBeUndefined();
      });

      it('[onboarding] keeps that the set-up is finished, whatever changes later, for one person', async () => {
        const before = await found(ann);
        expect(await people.noteSetUpFinished(ann)).toBe(true);
        expect(await people.find(ann)).toEqual({ ...before, isSetUp: true });
        expect(await people.noteSetUpFinished(ann)).toBe(true);
        await people.changeSettings(ann, { startingSet: 'all' });
        await people.changeProfile(ann, 1, { profile: { ...ANN, city: 'Perth' }, owner });
        expect((await found(ann)).isSetUp).toBe(true);
        expect((await found(ben)).isSetUp).toBe(false);
        expect(await people.noteSetUpFinished(cleo)).toBe(false);
      });

      it('[mailbox] keeps that somebody sends every letter by hand, for one person, and says whether that is new', async () => {
        const before = await found(ann);
        expect(before.sendsByHand).toBe(false);
        expect(await people.rememberByHand(ann, false)).toBe(false);
        expect(await people.rememberByHand(ann, true)).toBe(true);
        expect(await people.find(ann)).toEqual({ ...before, sendsByHand: true });
        expect(await people.rememberByHand(ann, true)).toBe(false);
        await people.changeSettings(ann, { startingSet: 'all' });
        await people.changeProfile(ann, 1, { profile: { ...ANN, city: 'Perth' }, owner });
        await people.noteSetUpFinished(ann);
        expect((await found(ann)).sendsByHand).toBe(true);
        expect((await found(ben)).sendsByHand).toBe(false);
        expect(await people.rememberByHand(ann, false)).toBe(true);
        expect((await found(ann)).sendsByHand).toBe(false);
        expect(await people.rememberByHand(cleo, true)).toBe(false);
      });

      it('[onboarding] keeps whether sellers of work contacts are written to, and changes nothing else', async () => {
        await harness.known.recordFolder(ann);
        const before = await found(ann);
        expect(before).toMatchObject({ workContacts: false, consent: { profileVersion: 1 } });
        expect(await people.changeSettings(ann, { workContacts: true })).toBe(true);
        expect(await people.find(ann)).toEqual({ ...before, workContacts: true });
        expect(await people.changeSettings(ann, { displayName: 'Ann' })).toBe(true);
        expect(await people.find(ann)).toEqual({
          ...before,
          displayName: 'Ann',
          workContacts: true,
        });
        expect(await people.changeSettings(ann, { workContacts: false })).toBe(true);
        expect(await people.find(ann)).toEqual({ ...before, displayName: 'Ann' });
        expect(await people.listConsents(ann)).toHaveLength(1);
        expect(await harness.known.folderStatus(ann)).toBe('made');
      });

      it('[consent] changes a setting only for the version of the details that is given', async () => {
        const wider = { startingSet: 'all', workContacts: true } as const;
        const before = await found(ann);
        for (const other of [0, 2]) {
          expect(await people.changeSettings(ann, wider, other)).toBe(false);
        }
        expect(await people.find(ann)).toEqual(before);
        expect(await people.changeSettings(ann, wider, 1)).toBe(true);
        expect(await people.find(ann)).toEqual({ ...before, ...wider });
        // It takes a new one after a consent was taken back, as it does after a change.
        await people.takeBackConsent(ann, { by: owner, at: at(3) });
        expect(await people.changeSettings(ann, { displayName: 'Ann' }, 1)).toBe(false);
        expect(await people.changeSettings(ann, { displayName: 'Ann' }, 2)).toBe(true);
      });

      it('[consent] changes a setting only while both choices are the ones that were counted', async () => {
        const [all, sellers] = [{ startingSet: 'all' }, { workContacts: true }] as const;
        const before = await found(ann);
        for (const other of [
          { ...FEWEST, ...all },
          { ...FEWEST, ...sellers },
        ]) {
          expect(await people.changeSettings(ann, all, 1, other)).toBe(false);
        }
        expect(await people.changeSettings(ann, all, 2, FEWEST)).toBe(false);
        expect(await people.find(ann)).toEqual(before);
        const both = [
          await people.changeSettings(ann, all, 1, FEWEST),
          await people.changeSettings(ann, sellers, 1, FEWEST),
        ];
        expect(both).toEqual([true, false]);
        expect(await people.find(ann)).toEqual({ ...before, ...all });
      });

      it.each([
        ['all brokers', { startingSet: 'all', workContacts: false }],
        ['sellers of work contacts', { startingSet: 'people-search', workContacts: true }],
        ['both', { startingSet: 'all', workContacts: true }],
      ] as const)(
        '[consent] goes back to the fewest companies after a move, and only then: %s',
        async (_what, wider) => {
          await people.changeSettings(ann, { ...wider, displayName: 'Mum' });
          const before = await found(ann);
          const inTown = { ...ANN, city: 'Perth', region: 'Western Australia' };
          expect(await people.changeProfile(ann, 1, { profile: inTown })).toBe('saved');
          const kept = { ...before, profile: inTown, profileVersion: 2, consent: undefined };
          expect(await found(ann)).toEqual(kept);
          const abroad = { ...BEN, name: ANN.name };
          const consent = consentBy(owner);
          expect(await people.changeProfile(ann, 2, { profile: abroad, consent })).toBe('saved');
          const moved = {
            ...kept,
            ...FEWEST,
            profile: abroad,
            profileVersion: 3,
            consent: { ...consent, profileVersion: 3 },
          };
          expect(await found(ann)).toEqual(moved);
          // The yes was to a number, and that may be another one by now.
          expect(await people.changeProfile(ann, 3, { profile: ANN })).toBe('saved');
          expect(await found(ann)).toMatchObject({ profile: ANN, ...FEWEST });
        },
      );

      it('[consent] never keeps a choice for a place that changes at the same moment', async () => {
        const abroad = { ...BEN, name: ANN.name };
        await Promise.all([
          people.changeSettings(ann, { startingSet: 'all', workContacts: true }, 1),
          people.changeProfile(ann, 1, { profile: abroad }),
        ]);
        expect(await found(ann)).toMatchObject({ profile: abroad, ...FEWEST });
      });

      it('[consent] counts the one that was added last, whatever the clock said, and keeps all', async () => {
        const later = consentBy(helper, { givenAt: at(0), wording: 'A new text\n' });
        expect(await people.addConsent(ann, 1, later)).toBe(true);
        expect((await found(ann)).consent).toEqual({ ...later, profileVersion: 1 });
        const last = consentBy(owner, { givenAt: at(-5), givenFor: 'guardian' });
        expect(await people.addConsent(ann, 1, last)).toBe(true);
        expect((await found(ann)).consent).toEqual({ ...last, profileVersion: 1 });
        expect((await people.listConsents(ann)).map(({ givenAt }) => givenAt)).toEqual([
          at(1),
          at(0),
          at(-5),
        ]);
      });

      it('[consent] still says who gave it after that account is deleted', async () => {
        await people.addConsent(ann, 1, consentBy(helper));
        await harness.removeAccount(helper);
        expect((await found(ann)).consent).toMatchObject({ givenBy: helper });
      });

      describe('[consent] taking a consent back', () => {
        const takenBack = { by: owner, at: at(7) };

        it('ends it at once, changes nothing else, and is in the history', async () => {
          const before = await found(ann);
          expect(await people.listConsents(ann)).toEqual([
            { ...before.consent, takenBack: undefined },
          ]);
          expect(await people.takeBackConsent(ann, takenBack)).toBe(true);
          expect(await people.find(ann)).toEqual({
            ...before,
            consent: undefined,
            profileVersion: 2,
          });
          expect(await people.listConsents(ann)).toEqual([{ ...before.consent, takenBack }]);
        });

        it('lets none count that was given earlier for the same details', async () => {
          await people.addConsent(ann, 1, consentBy(owner, { wording: 'Once more' }));
          expect(await people.takeBackConsent(ann, takenBack)).toBe(true);
          expect((await found(ann)).consent).toBeUndefined();
          const history = await people.listConsents(ann);
          expect(history.map((each) => each.takenBack)).toEqual([undefined, takenBack]);
        });

        it('does nothing when none counts', async () => {
          await people.takeBackConsent(ann, takenBack);
          const [before, history] = [await people.find(ann), await people.listConsents(ann)];
          expect(await people.takeBackConsent(ann, { by: helper, at: at(9) })).toBe(false);
          expect(await people.find(ann)).toEqual(before);
          expect(await people.listConsents(ann)).toEqual(history);

          await people.changeProfile(ben, 1, { profile: { ...BEN, city: 'Banff' } });
          expect(await people.takeBackConsent(ben, takenBack)).toBe(false);
          expect((await found(ben)).profileVersion).toBe(2);
          const [ofBen] = await people.listConsents(ben);
          expect(ofBen?.takenBack).toBeUndefined();
        });

        it('takes no consent any more to what was shown before, and takes new ones', async () => {
          await people.takeBackConsent(ann, takenBack);
          const late = consentBy(owner, { wording: 'Late' });
          expect(await people.addConsent(ann, 1, late)).toBe(false);
          const moved = { profile: { ...ANN, city: 'Perth' }, consent: late };
          expect(await people.changeProfile(ann, 1, moved)).toBe('not-current');
          expect(await people.add(newPerson(cleo, { profile: ANN, consent: late }))).toBe(ann);
          expect((await found(ann)).consent).toBeUndefined();
          expect(await people.listConsents(ann)).toHaveLength(1);

          // The clock is set back in between. Only the order counts.
          for (const version of [2, 3, 4]) {
            const consent = consentBy(owner, { givenAt: at(-version), wording: String(version) });
            expect(await people.addConsent(ann, version, consent)).toBe(true);
            expect((await found(ann)).consent).toEqual({ ...consent, profileVersion: version });
            const ended = { by: helper, at: at(-version) };
            expect(await people.takeBackConsent(ann, ended)).toBe(true);
            expect((await found(ann)).consent).toBeUndefined();
          }
          const history = await people.listConsents(ann);
          expect(history.map((each) => each.takenBack?.by)).toEqual([
            owner,
            helper,
            helper,
            helper,
          ]);
        });

        it('is followed by details of their own version, with a consent or without', async () => {
          await people.takeBackConsent(ann, takenBack);
          await people.changeProfile(ann, 2, { profile: { ...ANN, city: 'Perth' } });
          expect(await found(ann)).toMatchObject({ profileVersion: 3, consent: undefined });
          const consent = consentBy(owner, { wording: 'With the change' });
          await people.changeProfile(ann, 3, { profile: ANN, consent });
          expect((await found(ann)).consent).toEqual({ ...consent, profileVersion: 4 });
        });

        it('still says who did it after that account is deleted', async () => {
          await people.takeBackConsent(ann, { by: helper, at: at(7) });
          await harness.removeAccount(helper);
          expect(await people.listConsents(ann)).toMatchObject([
            { givenBy: owner, takenBack: { by: helper, at: at(7) } },
          ]);
        });

        it('does it once when it is asked twice at once', async () => {
          const ended = await Promise.all([
            people.takeBackConsent(ann, { by: owner, at: at(7) }),
            people.takeBackConsent(ann, { by: helper, at: at(8) }),
          ]);
          expect([...ended].sort()).toEqual([false, true]);
          expect(await found(ann)).toMatchObject({ profileVersion: 2, consent: undefined });
          const [consent] = await people.listConsents(ann);
          expect(consent?.takenBack?.by).toBe(ended[0] ? owner : helper);
        });

        it('leaves no consent when somebody agrees or changes the details at the same moment', async () => {
          const late = consentBy(helper, { wording: 'Late' });
          await Promise.all([
            people.addConsent(ann, 1, late),
            people.takeBackConsent(ann, takenBack),
          ]);
          expect((await found(ann)).consent).toBeUndefined();
          await Promise.all([
            people.takeBackConsent(ben, takenBack),
            people.changeProfile(ben, 1, { profile: { ...BEN, city: 'Banff' }, consent: late }),
          ]);
          expect((await found(ben)).consent).toBeUndefined();
        });

        it('loses no setting that is changed at the same moment', async () => {
          await Promise.all([
            people.takeBackConsent(ann, takenBack),
            people.changeSettings(ann, { startingSet: 'all', displayName: 'Ann' }),
          ]);
          expect(await found(ann)).toMatchObject({
            startingSet: 'all',
            displayName: 'Ann',
            consent: undefined,
          });
        });

        it('[isolation-rule-1] keeps the record of the folder, and goes with the person', async () => {
          await harness.known.recordFolder(ben);
          await people.takeBackConsent(ben, takenBack);
          expect(await harness.known.folderStatus(ben)).toBe('made');
          await people.takeBackConsent(ann, takenBack);
          expect(await people.removeWithoutFolder(ann)).toBe(true);
          expect(await people.listConsents(ann)).toEqual([]);
          // The same id has no past.
          await people.add(newPerson(ann, { consent: consentBy(owner) }));
          expect(await found(ann)).toMatchObject({
            profileVersion: 1,
            consent: { givenBy: owner },
          });
        });
      });

      it('saves one of two changes that are made at once, and not a mixture', async () => {
        const [one, two] = [
          { ...BEN, name: 'Bea One', city: 'One' },
          { ...BEN, name: 'Bea Two', region: 'Two' },
        ];
        const saved = await Promise.all([
          people.changeProfile(ben, 1, {
            profile: one,
            consent: consentBy(owner, { wording: 'One' }),
          }),
          people.changeProfile(ben, 1, {
            profile: two,
            consent: consentBy(helper, { wording: 'Two' }),
          }),
        ]);
        expect([...saved].sort()).toEqual(['not-current', 'saved']);
        const person = await found(ben);
        expect(person.profile).toEqual(saved[0] === 'saved' ? one : two);
        expect(person.consent?.wording).toBe(saved[0] === 'saved' ? 'One' : 'Two');
        expect(await people.listConsents(ben)).toHaveLength(2);
      });

      it('[consent] counts no consent to details that change at the same moment', async () => {
        await Promise.all([
          people.addConsent(ann, 1, consentBy(helper)),
          people.changeProfile(ann, 1, { profile: { ...ANN, city: 'Perth' } }),
        ]);
        expect(await found(ann)).toMatchObject({ profileVersion: 2, consent: undefined });
      });

      it('[isolation-rule-1] has no folder for a new person, and keeps the record whatever changes', async () => {
        expect(await harness.known.folderStatus(ann)).toBe('never-made');
        await people.changeProfile(ann, 1, {
          profile: { ...ANN, city: 'Perth' },
          consent: consentBy(owner),
        });
        await people.changeSettings(ann, { displayName: 'Ann' });
        await people.addConsent(ann, 2, consentBy(helper));
        expect(await harness.known.folderStatus(ann)).toBe('never-made');

        await harness.known.recordFolder(ann);
        await people.changeProfile(ann, 2, { profile: ANN, consent: consentBy(owner) });
        await people.changeSettings(ann, { displayName: 'Mum', startingSet: 'all' });
        await people.addConsent(ann, 3, consentBy(helper));
        await people.add(newPerson(cleo, { profile: ANN }));
        await people.add(newPerson(ann, { profile: ANN })).catch(() => 'refused');
        expect(await harness.known.folderStatus(ann)).toBe('made');
        expect(await harness.known.folderStatus(ben)).toBe('never-made');
      });

      it('[isolation-rule-1] lists and takes back only people whose folder was not recorded', async () => {
        expect(await people.listWithoutFolder()).toEqual([ann, ben]);
        await harness.known.recordFolder(ben);
        expect(await people.listWithoutFolder()).toEqual([ann]);
        const before = await people.find(ben);
        const withFolder = [{ id: ben, displayName: before?.displayName }];
        expect(await people.listWithFolder()).toEqual(withFolder);

        expect(await people.removeWithoutFolder(ben)).toBe(false);
        expect(await people.find(ben)).toEqual(before);
        expect(await people.removeWithoutFolder(ann)).toBe(true);
        expect(await people.find(ann)).toBeUndefined();
        expect(await people.listConsents(ann)).toEqual([]);
        // There is nobody to take back, which is what the caller wants.
        expect(await people.removeWithoutFolder(ann)).toBe(true);
        expect(await people.listFor(owner)).toEqual({ ids: [ben], leftOut: [] });
      });

      describe('one of whom cannot be read', () => {
        beforeEach(async () => {
          await people.changeSettings(ann, { startingSet: 'all', workContacts: true });
          await people.changeProfile(ann, 1, { profile: { ...ANN, city: 'Perth' } });
          await people.addConsent(ann, 2, consentBy(helper));
          await harness.damage(ann);
        });

        it('says who it is and what is damaged, and leaves the other one alone', async () => {
          const failure = await people.find(ann).catch((error: unknown) => error);
          expect(failure).toBeInstanceOf(UnreadablePersonError);
          expect(failure).toMatchObject({ personId: ann, column: 'person.other_emails' });
          expect(await people.listFor(owner)).toEqual({ ids: [ann, ben], leftOut: [] });
          expect((await found(ben)).profile).toEqual(BEN);
          expect(await people.add(newPerson(cleo, { profile: { ...BEN, name: 'Cleo' } }))).toBe(
            cleo,
          );
        });

        it('replaces all that was there, and counts no earlier consent', async () => {
          expect(await people.replaceUnreadable(ann, { profile: ANN, owner })).toBe('saved');
          expect(await people.find(ann)).toEqual({
            id: ann,
            displayName: 'Ann Example',
            // As for a new person, because nobody could see what it was.
            startingSet: 'people-search',
            workContacts: false,
            reviewMode: 'every_batch',
            profile: ANN,
            profileVersion: 3,
            consent: undefined,
            isSetUp: false,
            sendsByHand: false,
          });
          expect(await people.listConsents(ann)).toHaveLength(2);
          expect(await harness.access.findOwner(ann)).toBe(owner);
          expect(await people.addConsent(ann, 3, consentBy(owner))).toBe(true);
        });

        it('gets a version that the details never had, also when nobody agreed to the last ones', async () => {
          await people.changeProfile(ben, 1, { profile: { ...BEN, city: 'Banff' } });
          await people.changeProfile(ben, 2, { profile: { ...BEN, city: 'Calgary' } });
          await harness.damage(ben);
          expect(await people.replaceUnreadable(ben, { profile: BEN })).toBe('saved');
          expect((await found(ben)).profileVersion).toBe(4);
        });

        it('[consent] saves the consent that comes with it, for the new details', async () => {
          const consent = consentBy(owner, { givenAt: at(9) });
          expect(await people.replaceUnreadable(ann, { profile: ANN, consent })).toBe('saved');
          expect((await found(ann)).consent).toEqual({ ...consent, profileVersion: 3 });
          expect(await people.listConsents(ann)).toHaveLength(3);
        });

        it('[consent] has nothing taken back, and none that counts after the repair', async () => {
          const taking = people.takeBackConsent(ann, { by: owner, at: at(7) });
          await expect(taking).rejects.toThrow(UnreadablePersonError);
          expect(await people.replaceUnreadable(ann, { profile: ANN })).toBe('saved');
          expect((await found(ann)).consent).toBeUndefined();
          const history = await people.listConsents(ann);
          expect(history.map((each) => each.takenBack)).toEqual([undefined, undefined]);
        });

        it('[consent] still has none after the repair when it was taken back before', async () => {
          await people.takeBackConsent(ben, { by: owner, at: at(7) });
          await harness.damage(ben);
          expect(await people.replaceUnreadable(ben, { profile: BEN })).toBe('saved');
          expect(await found(ben)).toMatchObject({ profileVersion: 3, consent: undefined });
          expect(await people.addConsent(ben, 3, consentBy(owner))).toBe(true);
          expect((await found(ben)).consent).toMatchObject({ profileVersion: 3 });
        });

        it('replaces nobody who can be read, or who is not there', async () => {
          const before = await people.find(ben);
          const change = { profile: { ...BEN, city: 'Banff' }, consent: consentBy(owner) };
          expect(await people.replaceUnreadable(ben, change)).toBe('not-current');
          expect(await people.replaceUnreadable(cleo, change)).toBe('not-current');
          expect(await people.find(ben)).toEqual(before);
          expect(await people.listConsents(ben)).toHaveLength(1);
        });

        it('is replaced once when two do it at once', async () => {
          const saved = await Promise.all([
            people.replaceUnreadable(ann, { profile: { ...ANN, city: 'One' } }),
            people.replaceUnreadable(ann, { profile: { ...ANN, city: 'Two' } }),
          ]);
          expect([...saved].sort()).toEqual(['not-current', 'saved']);
          const city = saved[0] === 'saved' ? 'One' : 'Two';
          expect(await found(ann)).toMatchObject({ profile: { city }, profileVersion: 3 });
        });

        it('does not become the same as another person of the owner', async () => {
          const change = { profile: BEN, owner };
          expect(await people.replaceUnreadable(ann, change)).toEqual({ sameAs: ben });
          await expect(people.find(ann)).rejects.toThrow(UnreadablePersonError);
        });

        it('[isolation-rule-1] keeps the record of the folder', async () => {
          await harness.known.recordFolder(ann);
          await people.replaceUnreadable(ann, { profile: ANN });
          expect(await harness.known.folderStatus(ann)).toBe('made');
        });
      });
    });
  });
}
