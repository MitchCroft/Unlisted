import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONSENT_WORDINGS, FIELD_NAMES } from '@unlisted/core';
import { openApp, settled, type OpenedApp } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, ZOE } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

const YES = 'I agree to this';
const NAMES = FIELD_NAMES;

const field = (name: string) => screen.getByLabelText(name);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const press = async (name: string | RegExp, role: 'button' | 'checkbox' | 'radio' = 'button') => {
  fireEvent.click(screen.getByRole(role, { name }));
  await settled();
};
/** What a screen reader says about a field: its error and more. */
const said = (name: string) => {
  const ids = field(name).getAttribute('aria-describedby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
};
const outcome = () => document.querySelector('.ui-outcome')?.textContent;
const step = (name: string) =>
  within(screen.getByRole('navigation', { name: 'Parts of the set-up' })).getByRole('link', {
    name: new RegExp(name),
  });
const letter = () => document.querySelector('.ui-sheet')?.textContent ?? '';

const nobody = (): PretendServer => {
  const pretend = new PretendServer();
  pretend.world.people.clear();
  return pretend;
};
const fillIn = (
  more: Partial<Record<'name' | 'email' | 'country' | 'region' | 'city', string>> = {},
) => {
  const typed = {
    name: 'Tess Example',
    email: 'tess@example.org',
    country: 'Australia',
    region: '',
    city: 'Hobart',
    ...more,
  };
  for (const [name, value] of Object.entries(typed)) type(NAMES[name as keyof typeof NAMES], value);
};
const newest = ({ pretend }: Pick<OpenedApp, 'pretend'>) =>
  [...pretend.world.people.values()].at(-1)?.person;

beforeEach(() => {
  setNarrow(false);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('[consent] test 17: what somebody agrees to', () => {
  it('is on the page in full before the box: what goes, what never does, and what comes of it', async () => {
    await openApp('/', nobody());
    const { points, yes } = CONSENT_WORDINGS.self;
    for (const { first, rest } of points) {
      expect(document.body).toHaveTextContent(`${first} ${rest}`);
    }
    expect(screen.getByRole('checkbox', { name: yes })).not.toBeChecked();
    expect(document.body).not.toHaveTextContent('You agree to that sentence for them');
  });

  it('shows a guardian the sentence that the letters say for somebody else', async () => {
    const opened = await openApp('/people/new');
    fillIn();
    expect(document.body).toHaveTextContent('“This is my own request about my own personal');
    expect(document.body).toHaveTextContent('You agree to that sentence for them.');
    await press('I agree to this for the person I look after', 'checkbox');
    await press('Save');
    expect(newest(opened)).toMatchObject({ hasConsent: true, givenFor: 'guardian' });
  });

  it('is sent with the text that was on the page, and only after the details', async () => {
    const opened = await openApp('/', nobody());
    fillIn();
    await press(YES, 'checkbox');
    await press('Save');
    expect(opened.changes().map(({ body }) => body)).toEqual([
      expect.objectContaining({ displayName: 'Tess Example' }),
      { wordingId: 'self-1', givenFor: 'self', basedOn: 1 },
    ]);
    expect(outcome()).toBe('Saved, with your agreement.');
    expect(newest(opened)?.hasConsent).toBe(true);
    expect(step('Your agreement')).toHaveTextContent('Done');
  });

  it('is not given by saving alone', async () => {
    const opened = await openApp('/', nobody());
    fillIn();
    await press('Save');
    expect(newest(opened)?.hasConsent).toBe(false);
    expect(outcome()).toBe('Saved. Nothing is sent until you agree.');
  });

  it('does not count for other details: the box is empty again, and says why', async () => {
    const opened = await openApp(`/people/${ZOE}/set-up`);
    expect(screen.getByRole('checkbox', { name: YES })).toBeChecked();
    type(NAMES.city, 'Leeds');
    expect(screen.getByRole('checkbox', { name: YES })).not.toBeChecked();
    expect(document.body).toHaveTextContent('You changed the details since you agreed');
    await press('Save');
    expect(opened.pretend.world.of(ZOE).person.hasConsent).toBe(false);
    await press(YES, 'checkbox');
    await press('Save');
    expect(opened.pretend.world.of(ZOE).person.hasConsent).toBe(true);
  });

  it('is there again when the details are as they were', async () => {
    await openApp(`/people/${ZOE}/set-up`);
    type(NAMES.city, 'Leeds');
    type(NAMES.city, 'York');
    expect(screen.getByRole('checkbox', { name: YES })).toBeChecked();
  });

  it('can be taken back, after a question', async () => {
    const opened = await openApp(`/people/${ZOE}/set-up`);
    const { person } = opened.pretend.world.of(ZOE);
    await press(YES, 'checkbox');
    await press('Save');
    expect(screen.getByRole('dialog', { name: 'Take your agreement back?' })).toBeInTheDocument();
    expect(person.hasConsent).toBe(true);
    await press('Take it back');
    expect(person.hasConsent).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is asked for again when the server has a newer text', async () => {
    const { pretend, changes } = await openApp('/', nobody());
    fillIn();
    await press(YES, 'checkbox');
    pretend.behave(
      { kind: 'refuses', refusal: { reason: 'wording-changed', details: {} } },
      'agree',
    );
    await press('Save');
    expect(screen.getByRole('checkbox', { name: YES })).not.toBeChecked();
    expect(document.body).toHaveTextContent('The text has changed since it was on this page.');
    pretend.behave({ kind: 'works' }, 'agree');
    await press(YES, 'checkbox');
    await press('Save');
    expect(
      changes()
        .map(({ url }) => url)
        .filter((url) => url === '/api/people'),
    ).toHaveLength(1);
    expect(outcome()).toBe('Saved, with your agreement.');
  });

  describe('when somebody agreed to an older text than the one of now', () => {
    const OLDER = 'There is a newer text since you agreed.';
    const open = async () => {
      const pretend = new PretendServer();
      const { person } = pretend.world.of(ZOE);
      person.wordingId = undefined;
      return { ...(await openApp(`/people/${ZOE}/set-up`, pretend)), person };
    };

    it('shows an empty box, and what it is about', async () => {
      await open();
      expect(screen.getByRole('checkbox', { name: YES })).not.toBeChecked();
      expect(document.body).toHaveTextContent(OLDER);
      expect(document.body).not.toHaveTextContent('You changed the details since you agreed');
      expect(step('Your agreement')).not.toHaveTextContent('Done');
    });

    it('takes a new yes without a change of the details', async () => {
      const { changes, person } = await open();
      await press(YES, 'checkbox');
      await press('Save');
      expect(changes().map(({ body }) => body)).toEqual([
        { wordingId: 'self-1', givenFor: 'self', basedOn: 3 },
      ]);
      expect(person.wordingId).toBe('self-1');
      expect(outcome()).toBe('Saved, with your agreement.');
      expect(document.body).not.toHaveTextContent(OLDER);
    });

    it('does not take the empty box for a wish to take it back', async () => {
      const { changes, person } = await open();
      type(NAMES.displayName, 'Zoe');
      await press('Save');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(changes().map(({ body }) => body)).toEqual([{ displayName: 'Zoe' }]);
      expect(person.hasConsent).toBe(true);
      expect(outcome()).toBe('Saved.');
    });
  });

  describe('when somebody else changes something while the page is open', () => {
    const open = async () => {
      const opened = await openApp(`/people/${ZOE}/set-up`);
      const { person } = opened.pretend.world.of(ZOE);
      const consents = () => opened.changes().filter(({ url }) => url.endsWith('/consent'));
      return { ...opened, person, consents };
    };
    const CHANGED = 'Somebody else has changed the details';

    it('is not given for details that were never on the page', async () => {
      const { person, consents, pretend } = await open();
      const details = { ...person.details, city: 'Derby' };
      Object.assign(person, { details, detailsVersion: 4, hasConsent: false });
      type(NAMES.displayName, 'Zoe');
      // The second time as well: the page still shows the old details.
      for (const _ of [1, 2]) {
        await press('Save');
        expect(document.body).toHaveTextContent(CHANGED);
        expect(outcome()).toBe('');
        expect(consents()).toEqual([]);
        expect(pretend.world.of(ZOE).person).toMatchObject({ details, hasConsent: false });
        expect(field(NAMES.displayName)).toHaveValue('Zoe');
      }
      await press('Load the newest details');
      expect(field(NAMES.city)).toHaveValue('Derby');
      expect(screen.getByRole('checkbox', { name: YES })).not.toBeChecked();
      await press(YES, 'checkbox');
      await press('Save');
      expect(consents().map(({ body }) => body)).toEqual([
        { wordingId: 'self-1', givenFor: 'self', basedOn: 4 },
      ]);
    });

    it('is not given again by a box that nobody ticked, after it was taken back', async () => {
      const { person, consents } = await open();
      Object.assign(person, { detailsVersion: 4, hasConsent: false });
      type(NAMES.displayName, 'Zoe');
      await press('Save');
      expect(document.body).toHaveTextContent(CHANGED);
      expect(consents()).toEqual([]);
      expect(person.hasConsent).toBe(false);
    });

    it('a helper does not write over it with the next save either', async () => {
      const { pretend } = await openApp(`/people/${BEN}/set-up`);
      fillIn({ name: 'Ben Example' });
      await press('Save');
      const { person } = pretend.world.of(BEN);
      const details = { ...person.details, city: 'Derby' };
      Object.assign(person, { details, detailsVersion: 2 });
      type(NAMES.displayName, 'Ben');
      await press('Save');
      expect(document.body).toHaveTextContent(CHANGED);
      await press('Save');
      expect(person.details).toEqual(details);
    });
  });

  it('is only for the owner: a helper sees the text, no box, and what happens next', async () => {
    const opened = await openApp(`/people/${BEN}/set-up`);
    expect(screen.queryByRole('checkbox', { name: /I agree/ })).toBeNull();
    expect(document.body).toHaveTextContent('Only the owner of these requests can agree.');
    fillIn({ name: 'Ben Example' });
    await press('Save');
    expect(outcome()).toBe('Saved.');
    opened.pretend.world.of(BEN).person.hasConsent = true;
    type(NAMES.city, 'Perth');
    await press('Save');
    expect(outcome()).toBe('Saved. Nothing is sent until the owner agrees to the new details.');
    expect(opened.changes().every(({ url }) => !url.includes('consent'))).toBe(true);
  });
});

describe('[jurisdictions] test 18: what the place means', () => {
  const facts = async (country: string, region = '') => {
    await openApp('/', nobody());
    fillIn({ country, region });
    return screen.getByText(/^What this means in/).closest('details')?.textContent ?? '';
  };

  it('names the law, the time we wait, who takes complaints and the companies there', async () => {
    const text = await facts('Australia');
    expect(text).toContain('Privacy Act 1988');
    expect(text).toContain('We wait 30 days before a reminder.');
    expect(text).toContain('the Office of the Australian Information Commissioner (OAIC)');
    expect(text).toContain(
      '12 companies on the list are there for Australia only: 8 by email, 4 by form.',
    );
    expect(text).toContain('may not be bound by the law in Australia');
    expect(document.body.textContent).not.toMatch(/deadline/i);
  });

  it('shows no law, and nobody who takes complaints, where the law has not started: Paraguay', async () => {
    const text = await facts('Paraguay');
    expect(text).toContain('What this means in Paraguay');
    expect(text).toContain('We wait 30 days');
    expect(text).not.toMatch(/Complaints go to/);
    expect(screen.queryByText('Law')).toBeNull();
    expect(text).toContain('1 company on the list is there for Paraguay only');
  });

  it('names nobody for complaints where there is nobody', async () => {
    const text = await facts('Kenya');
    expect(text).toContain('What this means in Kenya');
    expect(text).not.toContain('Complaints go to');
    expect(text).not.toContain('null');
  });

  it('does not say it of the United States, where most companies are', async () => {
    const text = await facts('United States', 'Texas');
    expect(text).toContain('What this means in Texas');
    expect(text).not.toContain('may not be bound');
  });

  it('says so where Unlisted has no letters', async () => {
    await openApp('/', nobody());
    fillIn({ country: 'China' });
    expect(document.body).toHaveTextContent('Unlisted cannot write letters for China yet.');
    expect(screen.queryByText(/^What this means in/)).toBeNull();
  });

  it('asks which law it is only where the country and the region do not say it', async () => {
    const opened = await openApp('/', nobody());
    fillIn({ country: 'Australia' });
    expect(screen.queryByLabelText('Which law the letters use')).toBeNull();
    fillIn({ country: 'United States', city: 'Austin' });
    await press('Save');
    expect(opened.changes()).toEqual([]);
    expect(field('Which law the letters use')).toHaveFocus();
    expect(said('Which law the letters use')).not.toBe('');
    type('Which law the letters use', 'texas');
    await press('Save');
    expect(newest(opened)?.details?.place).toBe('texas');
    type(NAMES.region, 'Florida');
    expect(field('Which law the letters use')).toHaveValue('us_other');
  });
});

describe('[onboarding] test 19: where the person lives', () => {
  it('says in plain sight that every letter states it, and shows that in the letter', async () => {
    await openApp('/', nobody());
    const sentence = screen.getByText(
      'Every letter states where you live now, and always the country.',
    );
    expect(sentence.closest('.ui-hint-bubble')).toBeNull();
    fillIn({ region: 'Tasmania' });
    expect(letter()).toContain('Hobart, Tasmania, Australia');
  });

  it('cannot be saved without a country', async () => {
    const { changes } = await openApp('/', nobody());
    fillIn({ country: '' });
    await press('Save');
    expect(changes()).toEqual([]);
    expect(field(NAMES.country)).toHaveFocus();
    expect(field(NAMES.country)).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('[onboarding] the letter beside the form', () => {
  it('shows gaps, and then what was typed', async () => {
    await openApp('/', nobody());
    for (const gap of ['your name', 'your address', 'your town', 'Not agreed yet']) {
      expect(letter()).toContain(gap);
    }
    fillIn();
    type(NAMES.otherEmails, 'old@example.org\nolder@example.org');
    await press(YES, 'checkbox');
    expect(letter()).toContain('I am Tess Example.');
    expect(letter()).toContain('Email address: tess@example.org');
    expect(letter()).toContain('Other email address: older@example.org');
    expect(letter()).not.toMatch(/your (name|address|town)|Not agreed/);
  });

  it('leaves the address out of the details that is only for these requests, and says why', async () => {
    await openApp('/', nobody());
    fillIn();
    type(NAMES.otherEmails, 'old@example.org');
    await press(NAMES.replyOnly, 'checkbox');
    expect(letter()).toContain('Email address: old@example.org');
    expect(letter()).not.toContain('Email address: tess@example.org');
    expect(letter()).toContain('I am writing from tess@example.org, an address I use only for');
  });
});

describe('[onboarding] saving the details', () => {
  it('takes what was typed to the server, and stays on the page', async () => {
    const opened = await openApp('/', nobody());
    fillIn();
    type(NAMES.otherEmails, 'old@example.org');
    type(NAMES.displayName, 'Tess');
    await press('Save');
    expect(newest(opened)).toMatchObject({
      displayName: 'Tess',
      details: { otherEmails: ['old@example.org'], country: 'Australia', place: 'australia' },
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Set up your requests' })).toBeVisible();
    expect(step('About you')).toHaveTextContent('Done');
    // The same page again changes nothing.
    const before = opened.changes().length;
    await press('Save');
    expect(opened.changes()).toHaveLength(before);
  });

  it('changes only the name on the screens without asking for a new agreement', async () => {
    const opened = await openApp(`/people/${ZOE}/set-up`);
    type(NAMES.displayName, 'Zoe');
    await press('Save');
    expect(opened.changes().map(({ body }) => body)).toEqual([{ displayName: 'Zoe' }]);
    expect(opened.pretend.world.of(ZOE).person.hasConsent).toBe(true);
  });

  it('asks about a region that it cannot place, and saves it after a yes', async () => {
    const opened = await openApp('/', nobody());
    opened.pretend.behave(
      {
        kind: 'refuses',
        refusal: { reason: 'confirm-place', details: { unclear: 'region' } },
      },
      'addPerson',
    );
    fillIn({ region: 'Somewhere' });
    await press('Save');
    expect(screen.getByRole('dialog', { name: 'Is this place right?' })).toHaveTextContent(
      '“Somewhere”',
    );
    opened.pretend.behave({ kind: 'works' }, 'addPerson');
    await press('Yes, save it');
    expect(opened.changes().at(-1)?.body).toMatchObject({ placeConfirmed: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not write over what somebody else has saved, and keeps what was typed until told', async () => {
    const opened = await openApp(`/people/${ZOE}/set-up`);
    const { person } = opened.pretend.world.of(ZOE);
    type(NAMES.name, 'Zoe Typed');
    Object.assign(person, {
      detailsVersion: 9,
      details: { ...person.details, city: 'Derby' },
    });
    await press('Save');
    expect(document.body).toHaveTextContent('Somebody else has changed the details');
    expect(field(NAMES.name)).toHaveValue('Zoe Typed');
    expect(person.details?.name).toBe('Zoe Example');
    await press('Load the newest details');
    expect(field(NAMES.city)).toHaveValue('Derby');
    expect(field(NAMES.name)).toHaveValue('Zoe Example');
    expect(document.activeElement).not.toBe(document.body);
  });

  it('says so when the newest details cannot be loaded, and keeps what was typed', async () => {
    const { pretend } = await openApp(`/people/${ZOE}/set-up`);
    const { person } = pretend.world.of(ZOE);
    type(NAMES.name, 'Zoe Typed');
    Object.assign(person, { detailsVersion: 9, details: { ...person.details, city: 'Derby' } });
    await press('Save');
    pretend.behave({ kind: 'no-connection' }, 'person');
    await press('Load the newest details');
    expect(document.body).toHaveTextContent('The newest details could not be loaded');
    expect(document.body).toHaveTextContent('What you typed is still here.');
    expect(field(NAMES.name)).toHaveValue('Zoe Typed');
    expect(field(NAMES.city)).toHaveValue('York');
    expect(person.details?.name).toBe('Zoe Example');
    pretend.behave({ kind: 'works' }, 'person');
    await press('Load the newest details');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(field(NAMES.name)).toHaveValue('Zoe Example');
    expect(field(NAMES.city)).toHaveValue('Derby');
    expect(document.body).not.toHaveTextContent('Somebody else has changed the details');
  });

  it('keeps the form until the newest details are there, also for somebody just added', async () => {
    const waiting: (() => void)[] = [];
    const pretend = new PretendServer(() => new Promise((resolve) => waiting.push(resolve)));
    pretend.world.people.clear();
    const opened = await openApp('/', pretend);
    fillIn();
    await press('Save');
    Object.assign(newest(opened) ?? {}, { detailsVersion: 9, displayName: 'Tess Newer' });
    type(NAMES.city, 'Perth');
    await press('Save');
    pretend.behave({ kind: 'slow', ms: 1 }, 'person');
    await press('Load the newest details');
    expect(field(NAMES.city)).toHaveValue('Perth');
    expect(screen.getByRole('button', { name: 'Loading' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    waiting.forEach((go) => {
      go();
    });
    await settled();
    expect(field(NAMES.city)).toHaveValue('Hobart');
    expect(field(NAMES.displayName)).toHaveValue('Tess Newer');
  });

  it('keeps what was typed while it was saving', async () => {
    const waiting: (() => void)[] = [];
    const pretend = new PretendServer(() => new Promise((resolve) => waiting.push(resolve)));
    await openApp(`/people/${ZOE}/set-up`, pretend);
    type(NAMES.city, 'Leeds');
    pretend.behave({ kind: 'slow', ms: 1 }, 'saveDetails');
    await press('Save');
    type(NAMES.city, 'Leeds North');
    waiting.forEach((go) => {
      go();
    });
    await settled();
    expect(pretend.world.of(ZOE).person.details?.city).toBe('Leeds');
    expect(field(NAMES.city)).toHaveValue('Leeds North');
    await press('Save');
    waiting.forEach((go) => {
      go();
    });
    await settled();
    expect(pretend.world.of(ZOE).person.details?.city).toBe('Leeds North');
  });

  it('leads to somebody who was added already', async () => {
    const { pretend } = await openApp('/people/new');
    pretend.behave(
      { kind: 'refuses', refusal: { reason: 'already-added', details: { id: BEN } } },
      'addPerson',
    );
    fillIn();
    await press('Save');
    expect(screen.getByRole('link', { name: 'Open the set-up of that person' })).toHaveAttribute(
      'href',
      `/people/${BEN}/set-up`,
    );
  });

  it('repairs details that cannot be read, from an empty form that says so', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).isDamaged = true;
    const opened = await openApp(`/people/${ZOE}/set-up`, pretend);
    expect(document.body).toHaveTextContent('These details cannot be read any more');
    expect(field(NAMES.name)).toHaveValue('');
    fillIn();
    await press('Save');
    expect(opened.changes()[0]?.body).toMatchObject({ basedOn: 0 });
    expect(pretend.world.of(ZOE).person.details?.name).toBe('Tess Example');
    expect(document.body).not.toHaveTextContent('These details cannot be read any more');
  });

  it('says that letters go only to the fewest companies again after a move', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).person.startingSet = 'all';
    await openApp(`/people/${ZOE}/set-up`, pretend);
    type(NAMES.country, 'Australia');
    await press('Save');
    expect(outcome()).toContain('letters go only to people-search sites again');
  });

  it('says what went wrong, and keeps what was typed', async () => {
    const { pretend } = await openApp('/', nobody());
    pretend.behave({ kind: 'no-connection' }, 'addPerson');
    fillIn();
    await press('Save');
    expect(screen.getByRole('alert')).toHaveTextContent('The details could not be saved');
    expect(field(NAMES.name)).toHaveValue('Tess Example');
    pretend.behave({ kind: 'works' }, 'addPerson');
    await press('Save');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(outcome()).toContain('Saved.');
  });

  it('asks before what was typed is lost', async () => {
    await openApp(`/people/${ZOE}/set-up`);
    type(NAMES.city, 'Leeds');
    fireEvent.click(screen.getByRole('link', { name: 'Go to the overview' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(field(NAMES.city)).toHaveValue('Leeds');
  });

  it('asks before a yes is lost that was only ticked', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).person.hasConsent = false;
    await openApp(`/people/${ZOE}/set-up`, pretend);
    await press(YES, 'checkbox');
    fireEvent.click(screen.getByRole('link', { name: 'Go to the overview' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: YES, hidden: true })).toBeChecked();
  });

  it('[isolation-rule-1] offers nothing to change to somebody who may only look', async () => {
    const pretend = new PretendServer();
    pretend.world.of(BEN).person.mayDo = 'view';
    const { asked } = await openApp(`/people/${BEN}/set-up`, pretend);
    expect(document.body).toHaveTextContent('You can look at these requests, but not change them.');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(asked.some(({ url }) => url.includes(BEN))).toBe(false);
  });
});

describe('[accessibility] test 21: the set-up without a mouse and without the screen', () => {
  it('has a name for every field, button and link, and every hint is with its own', async () => {
    await openApp('/', nobody());
    for (const role of ['textbox', 'combobox', 'checkbox', 'radio', 'button', 'link'] as const) {
      const found = screen.queryAllByRole(role, { hidden: true });
      for (const element of found) expect(element).toHaveAccessibleName();
    }
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('group', { name: 'Where you live now' })).toBeInTheDocument();
  });

  it('leads to the first field that is wrong, and says at each what is wrong with it', async () => {
    const { changes } = await openApp('/', nobody());
    await press('Save');
    expect(field(NAMES.name)).toHaveFocus();
    for (const name of [NAMES.name, NAMES.email, NAMES.country, NAMES.city]) {
      expect(field(name)).toHaveAttribute('aria-invalid', 'true');
      expect(said(name), name).toMatch(/\w+/);
      // The field has its name already.
      expect(said(name)).not.toContain(`${name}: `);
    }
    expect(changes()).toEqual([]);
    type(NAMES.name, 'Tess Example');
    expect(field(NAMES.name)).not.toHaveAttribute('aria-invalid');
    expect(field(NAMES.email)).toHaveAttribute('aria-invalid', 'true');
  });

  it('opens the closed part when a field in it is wrong', async () => {
    await openApp('/', nobody());
    fillIn();
    type(NAMES.otherEmails, 'no address');
    fireEvent.click(screen.getByText('Other addresses, and what Unlisted calls you'));
    await press('Save');
    await waitFor(() => {
      expect(field(NAMES.otherEmails)).toHaveFocus();
    });
    expect(field(NAMES.otherEmails).closest('details')).toHaveAttribute('open');
  });

  it('shows the problems that only the server finds at their fields as well', async () => {
    const pretend = nobody();
    const { fetch } = pretend;
    const problems = [
      { field: 'details.otherEmails.0', message: `${NAMES.otherEmails}: Not this one` },
    ];
    Object.assign(pretend, {
      fetch: (url: string, init: RequestInit) =>
        init.method === 'POST'
          ? Promise.resolve(
              new Response(
                JSON.stringify({ statusCode: 400, error: 'x', message: 'x', problems }),
                {
                  status: 400,
                },
              ),
            )
          : fetch(url, init),
    });
    await openApp('/', pretend);
    fillIn();
    await press('Save');
    expect(said(NAMES.otherEmails)).toContain('Not this one');
    expect(field(NAMES.otherEmails)).toHaveFocus();
  });

  it('shows a phone the form or the letter, and what was typed is there again', async () => {
    setNarrow(true);
    await openApp('/', nobody());
    fillIn();
    await press('See the letter');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('What every letter');
    await press('Back to the form');
    expect(field(NAMES.name)).toHaveValue('Tess Example');
  });
});

describe('[no-secrets-logged] personal details', () => {
  it('stay out of the address, the storage of the browser and the log', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const { asked } = await openApp('/', nobody());
    fillIn();
    await press(YES, 'checkbox');
    await press('Save');
    const places = [
      window.location.href,
      JSON.stringify(window.history.state),
      JSON.stringify([localStorage, sessionStorage]),
      document.cookie,
      document.title,
      ...asked.map(({ url }) => url),
      ...logs.flatMap((log) => log.mock.calls.flat().map(String)),
    ].join('\n');
    expect(places).not.toMatch(/tess|hobart/i);
  });
});
