import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { FIELD_NAMES as DETAILS } from '@unlisted/core';
import type { OpenedApp } from '../../server/pretend/open-app.js';
import { PLACES, ZOE } from '../../server/pretend/world.js';
import { setNarrow } from '../../ui/narrow.test-helper.js';
import {
  atTheMailbox,
  openSetUp,
  part,
  press,
  step,
  type,
} from '../../server/pretend/open-set-up.js';

const FEW = /^People-search sites/;
const ALL = /^All companies on the list/;
const WORK = 'Also companies that sell work contact details';
const YES = 'Yes, write to all';

const companies = () => part('Which companies');
const question = () => within(companies()).queryByRole('heading', { name: 'One question first' });
const radio = (name: RegExp) => screen.getByRole('radio', { name });
const work = () => screen.getByRole('checkbox', { name: WORK });
const choices = ({ changes }: OpenedApp) =>
  changes()
    .filter(({ url }) => url.endsWith('/choices'))
    .map(({ body }) => body);
/** What the pretend server counts for Zoe, who lives in the United Kingdom. */
const uk = PLACES.places.find(({ place }) => place === 'uk')?.companies;
if (uk === undefined) throw new Error('There is no such place');
const MORE = uk.all - uk.peopleSearch;

beforeEach(() => {
  setNarrow(false);
});

describe('[onboarding] test 20: which companies get a letter', () => {
  it('begins with the small set, and the sellers of work contacts are off', async () => {
    await openSetUp(atTheMailbox());
    expect(radio(FEW)).toBeChecked();
    expect(radio(ALL)).not.toBeChecked();
    expect(work()).not.toBeChecked();
    expect(work()).toHaveAccessibleDescription(/this adds nobody/);
    expect(companies()).toHaveTextContent(`about ${String(uk.peopleSearch)} companies`);
    expect(step('Which companies')).toHaveTextContent('Done');
  });

  it('asks for a yes with the number before more companies get a letter', async () => {
    const opened = await openSetUp(atTheMailbox());
    const { person } = opened.pretend.world.of(ZOE);
    await press(ALL, 'radio');
    expect(question()).toBeInTheDocument();
    expect(companies()).toHaveTextContent(
      `About ${String(MORE)} more companies will get your name`,
    );
    expect(choices(opened)).toEqual([]);
    expect(step('Which companies')).not.toHaveTextContent('Done');

    await press(YES);
    expect(choices(opened)).toEqual([
      {
        startingSet: 'all',
        moreCompanies: { settings: ['startingSet'], companies: MORE, basedOn: 3 },
      },
    ]);
    expect(person.startingSet).toBe('all');
    expect(question()).toBeNull();
    expect(radio(ALL)).toBeChecked();
    expect(radio(ALL)).toHaveFocus();
    expect(companies()).toHaveTextContent('Saved.');
  });

  it('changes nothing after a no, and goes back to the choice of before', async () => {
    const opened = await openSetUp(atTheMailbox());
    await press(ALL, 'radio');
    await press('No, start small');
    expect(choices(opened)).toEqual([]);
    expect(radio(FEW)).toBeChecked();
    expect(radio(FEW)).toHaveFocus();
  });

  it('goes back to fewer at once, without a question', async () => {
    const opened = await openSetUp(atTheMailbox({ startingSet: 'all', workContacts: true }));
    await press(FEW, 'radio');
    expect(question()).toBeNull();
    await press(WORK, 'checkbox');
    expect(question()).toBeNull();
    expect(choices(opened)).toEqual([{ startingSet: 'people-search' }, { workContacts: false }]);
    expect(work()).not.toBeChecked();
  });

  it('says that the sellers of work contacts add nobody yet, and asks all the same', async () => {
    const opened = await openSetUp(atTheMailbox());
    await press(WORK, 'checkbox');
    expect(companies()).toHaveTextContent('This adds nobody for now.');
    expect(companies()).not.toHaveTextContent('About 0');
    await press('Yes, write to them too');
    expect(choices(opened)).toEqual([
      {
        workContacts: true,
        moreCompanies: { settings: ['workContacts'], companies: 0, basedOn: 3 },
      },
    ]);
    expect(work()).toBeChecked();
    expect(work()).toHaveFocus();
  });

  it('counts the sellers too when they were chosen before', async () => {
    await openSetUp(atTheMailbox({ workContacts: true }));
    await press(ALL, 'radio');
    const more = String(uk.allWithWorkContacts - uk.peopleSearch);
    expect(companies()).toHaveTextContent(`About ${more} more companies`);
  });

  it('asks once more with the number of the server when it is another one', async () => {
    const pretend = atTheMailbox();
    const opened = await openSetUp(pretend);
    await press(ALL, 'radio');
    const details = { settings: ['startingSet'], companies: 1234, basedOn: 3 } as const;
    pretend.behave(
      { kind: 'refuses', refusal: { reason: 'confirm-more-companies', details } },
      'saveChoices',
    );
    await press(YES);
    expect(companies()).toHaveTextContent('The number has changed');
    expect(companies()).toHaveTextContent('About 1234 more companies');
    expect(pretend.world.of(ZOE).person.startingSet).toBe('people-search');
    await press(YES);
    expect(choices(opened).at(-1)).toMatchObject({ moreCompanies: { companies: 1234 } });
  });

  it('does not take a yes for details that somebody else has changed', async () => {
    const { pretend } = await openSetUp(atTheMailbox());
    const { person } = pretend.world.of(ZOE);
    await press(ALL, 'radio');
    if (person.details === undefined) throw new Error('Zoe has details');
    Object.assign(person, { detailsVersion: 9, details: { ...person.details, city: 'Derby' } });
    await press(YES);
    expect(person.startingSet).toBe('people-search');
    expect(companies()).toHaveTextContent('Somebody else has changed the details');
    expect(radio(FEW)).toBeChecked();
    pretend.behave({ kind: 'no-connection' }, 'person');
    await press('Load the newest details');
    expect(companies()).toHaveTextContent('The newest details could not be loaded');
    pretend.behave({ kind: 'works' }, 'person');
    await press('Load the newest details');
    expect(screen.getByLabelText(DETAILS.city)).toHaveValue('Derby');
    expect(companies()).not.toHaveTextContent('Somebody else');
    await press(ALL, 'radio');
    await press(YES);
    expect(person.startingSet).toBe('all');
  });

  it('asks the owner again after a move, with the number of the new place', async () => {
    const opened = await openSetUp(atTheMailbox({ startingSet: 'all' }));
    type(DETAILS.country, 'Australia');
    await press('Save');
    expect(companies()).toHaveTextContent('You moved to Australia, so letters go to people-search');
    // 719 of them, less the 41 that get one anyway.
    expect(companies()).toHaveTextContent('Write to about 678 more companies there?');
    expect(radio(FEW)).toBeChecked();
    await press(YES);
    expect(choices(opened)).toEqual([
      {
        startingSet: 'all',
        moreCompanies: { settings: ['startingSet'], companies: 678, basedOn: 4 },
      },
    ]);
  });

  it('asks nothing after a move to a place without letters', async () => {
    await openSetUp(atTheMailbox({ startingSet: 'all' }));
    type(DETAILS.country, 'China');
    await press('Save');
    expect(question()).toBeNull();
    expect(document.body).toHaveTextContent('letters go only to people-search sites again.');
    expect(document.body).not.toHaveTextContent('asks whether to write to more again');
    expect(companies()).toHaveTextContent('Unlisted cannot write letters for this place yet.');
    expect(companies()).not.toHaveTextContent(/about \d/);
  });

  it('in a place without letters asks about the choice that was made, without a number', async () => {
    const opened = await openSetUp(atTheMailbox());
    type(DETAILS.country, 'China');
    await press('Save');
    await press(ALL, 'radio');
    expect(question()).toBeInTheDocument();
    expect(companies()).toHaveTextContent('can go to all companies on the list');
    expect(companies()).not.toHaveTextContent('Once all companies are chosen');
    expect(screen.queryByRole('button', { name: YES })).toBeNull();
    await press('Yes, choose all');
    await press(WORK, 'checkbox');
    expect(companies()).toHaveTextContent('Later, companies that sell work contact details');
    expect(companies()).not.toHaveTextContent(/about \d|once all companies are chosen/i);
    expect(screen.queryByRole('button', { name: YES })).toBeNull();
    await press('Yes, write to them too');
    expect(choices(opened)).toMatchObject([
      { startingSet: 'all', moreCompanies: { settings: ['startingSet'], companies: 0 } },
      { workContacts: true, moreCompanies: { settings: ['workContacts'], companies: 0 } },
    ]);
  });

  it('asks right under the choice that the question is about', async () => {
    await openSetUp(atTheMailbox());
    const isAfter = (one: HTMLElement, other: HTMLElement) =>
      (one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    await press(ALL, 'radio');
    const about = screen.getByRole('button', { name: YES });
    expect([isAfter(radio(ALL), about), isAfter(about, work())]).toEqual([true, true]);
    await press(WORK, 'checkbox');
    expect(isAfter(work(), screen.getByRole('button', { name: 'Yes, write to them too' }))).toBe(
      true,
    );
  });

  it('[isolation-rule-1] never asks a helper who moves somebody, and says who can choose', async () => {
    const pretend = atTheMailbox({ mayDo: 'manage', startingSet: 'all', workContacts: true });
    const opened = await openSetUp(pretend);
    type(DETAILS.country, 'Australia');
    await press('Save');
    expect(pretend.world.of(ZOE).person.startingSet).toBe('people-search');
    expect(question()).toBeNull();
    expect(document.body).toHaveTextContent(
      'letters go only to people-search sites again. Only the owner of these requests can choose more.',
    );
    expect(document.body).not.toHaveTextContent('asks whether to write to more again');
    expect(step('Which companies')).toHaveTextContent('Done');
    expect(part('Start')).not.toHaveTextContent('Answer the question');
    expect(choices(opened)).toEqual([]);
  });

  it('asks the server what is so when the answer got lost', async () => {
    const pretend = atTheMailbox();
    await openSetUp(pretend);
    pretend.behave({ kind: 'loses-answer' }, 'saveChoices');
    await press(ALL, 'radio');
    await press(YES);
    expect(companies()).toHaveTextContent('Saved.');
    expect(within(companies()).queryByRole('alert')).toBeNull();
    expect(radio(ALL)).toBeChecked();
    // Now the server cannot be asked either.
    pretend.behave({ kind: 'no-connection' }, 'person');
    await press(FEW, 'radio');
    expect(within(companies()).getByRole('alert')).toHaveTextContent(
      'Unlisted does not know whether the choice was saved',
    );
  });

  it('[isolation-rule-1] lets a helper go back to fewer, and nothing else', async () => {
    const opened = await openSetUp(atTheMailbox({ mayDo: 'manage' }));
    expect(radio(ALL)).toBeDisabled();
    expect(work()).toBeDisabled();
    expect(companies()).toHaveTextContent('Only the owner of these requests can choose more');
    opened.unmount();

    const more = await openSetUp(
      atTheMailbox({ mayDo: 'manage', startingSet: 'all', workContacts: true }),
    );
    await press(WORK, 'checkbox');
    await press(FEW, 'radio');
    expect(choices(more)).toEqual([{ workContacts: false }, { startingSet: 'people-search' }]);
    expect(radio(ALL)).toBeDisabled();
  });

  it('says what went wrong, and shows what is saved', async () => {
    const pretend = atTheMailbox({ startingSet: 'all' });
    pretend.behave({ kind: 'no-connection' }, 'saveChoices');
    await openSetUp(pretend);
    await press(FEW, 'radio');
    expect(within(companies()).getByRole('alert')).toHaveTextContent(
      'The choice could not be saved',
    );
    expect(radio(ALL)).toBeChecked();
  });

  it('[accessibility] reads out the question, and has a name for everything', async () => {
    await openSetUp(atTheMailbox());
    const places = within(companies()).getAllByRole('status');
    await press(ALL, 'radio');
    // In a place that was there before the words were.
    await waitFor(() => {
      expect(places.some((place) => place.textContent.includes('One question first'))).toBe(true);
    });
    expect(
      within(companies()).getByRole('radiogroup', { name: 'Which companies get a letter' }),
    ).toBeVisible();
    for (const element of within(companies()).getAllByRole('button')) {
      expect(element).toHaveAccessibleName();
    }
  });
});
