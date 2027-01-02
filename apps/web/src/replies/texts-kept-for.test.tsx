import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_KEPT_FOR_DAYS, type KeptFor, type PersonAnswer } from '@unlisted/core';
import { settled, type OpenedApp } from '../server/pretend/open-app.js';
import { atTheMailbox, openSetUp, part, press } from '../server/pretend/open-set-up.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NOW, ZOE } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';
import { OTHER_TIMES } from './texts.js';

beforeEach(() => {
  setNarrow(false);
});

const YEAR = 'For 12 months';
const OTHER = 'For another time';
const KEEP = /^Until I delete them/;
const DAY_MS = 24 * 60 * 60 * 1000;
const mailbox = () => part('(Your|The) mailbox');
const radio = (name: string | RegExp) => within(mailbox()).getByRole('radio', { name });
const time = () => within(mailbox()).getByLabelText('How long');
const choose = async (days: string) => {
  fireEvent.change(time(), { target: { value: days } });
  await settled();
};
const sent = ({ changes }: OpenedApp) =>
  changes()
    .filter(({ url }) => url.endsWith('/kept-for'))
    .map(({ body }) => body);
const dialog = () => within(screen.getByRole('dialog'));
const answer = async (name: string) => {
  await act(async () => {
    fireEvent.click(dialog().getByRole('button', { name }));
    await Promise.resolve();
  });
  await settled();
};
/** Zoe, with texts that came so many days ago in place of hers. */
function withTexts(ages: readonly number[], keptFor: KeptFor | undefined = 365): PretendServer {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  const [first] = of.replies;
  if (first === undefined) throw new Error('There is no reply');
  of.replies = ages.map((days, at) => ({
    ...{ ...first, id: `text-${String(at)}`, text: 'kept' },
    receivedAt: new Date(Date.parse(NOW) - days * DAY_MS).toISOString(),
  }));
  of.person.textsKeptFor = keptFor;
  return pretend;
}
const stored = (pretend: PretendServer) => pretend.world.of(ZOE).person.textsKeptFor;

describe('[retention] how long the texts of replies are kept', () => {
  it('is 12 months at first, with what a longer time means', async () => {
    await openSetUp(withTexts([]));
    expect(radio(YEAR)).toBeChecked();
    expect(mailbox()).toHaveTextContent('Replies can hold personal details.');
    expect(mailbox()).toHaveTextContent('Your letters to the companies stay');
  });

  it('can be until somebody deletes them, without a question', async () => {
    const pretend = withTexts([300]);
    const app = await openSetUp(pretend);
    await press(KEEP, 'radio');
    expect(sent(app)).toEqual([{ keep: 'until-deleted' }]);
    expect(radio(KEEP)).toBeChecked();
    expect(mailbox()).toHaveTextContent('All texts that are still there stay until you delete');
    // And back again, where all are younger.
    await press(YEAR, 'radio');
    expect(sent(app).at(-1)).toEqual({ keep: 'for-days', days: 365 });
    expect(radio(YEAR)).toBeChecked();
  });

  it('changes nothing before somebody has said which other time', async () => {
    const app = await openSetUp(withTexts([]));
    await press(OTHER, 'radio');
    expect(sent(app)).toEqual([]);
    expect(time()).toHaveValue('');
    expect(mailbox()).toHaveTextContent('they are kept for 12 months, as before');
    await choose('730');
    expect(sent(app)).toEqual([{ keep: 'for-days', days: 730 }]);
    expect(time()).toHaveValue('730');
    expect(mailbox()).toHaveTextContent('All texts that are still there are kept for 2 years.');
    expect(mailbox()).not.toHaveTextContent('as before');
  });

  it('asks before a shorter time lets texts go, and no leaves all as it is', async () => {
    const pretend = withTexts([10, 40, 50]);
    const app = await openSetUp(pretend);
    await press(OTHER, 'radio');
    await choose('30');
    expect(dialog().getByRole('heading')).toHaveTextContent('Take out the texts of 2 replies?');
    const asked = screen.getByRole('dialog');
    expect(asked).toHaveTextContent('They are older than 30 days.');
    expect(asked).toHaveTextContent('3 days at the earliest');
    expect(asked).toHaveTextContent('Until then you can choose a time that is long enough');
    expect(asked).toHaveTextContent('A backup from before still has them');
    expect(asked).not.toHaveTextContent('does not come back');
    // They would have stayed, so there is nothing to say about going back.
    expect(asked).not.toHaveTextContent('If you go back');
    expect(asked).not.toHaveTextContent('more now');
    await answer('Go back');
    expect(stored(pretend)).toBe(365);
    expect(time()).toHaveValue('');
    expect(mailbox()).toHaveTextContent('they are kept for 12 months, as before');

    await choose('30');
    await answer('Take them out');
    expect(sent(app).at(-1)).toEqual({ keep: 'for-days', days: 30, deletes: 2 });
    expect(time()).toHaveValue('30');
    expect(mailbox()).toHaveTextContent(
      'Saved. Texts are kept for 30 days. The 2 older ones are still there until 3 January at least.',
    );
  });

  it('asks again for a longer time that is not long enough for a text that is there', async () => {
    const pretend = withTexts([60, 200]);
    const app = await openSetUp(pretend);
    await press(OTHER, 'radio');
    await choose('30');
    await answer('Take them out');
    await choose('91');
    expect(dialog().getByRole('heading')).toHaveTextContent('Take out the text of 1 reply?');
    const asked = screen.getByRole('dialog');
    expect(asked).toHaveTextContent('It is older than 3 months.');
    expect(asked).toHaveTextContent('A backup from before still has it');
    expect(asked).toHaveTextContent('If you go back, texts are kept for 30 days, as before.');
    await answer('Go back');
    expect(stored(pretend)).toBe(30);

    await choose('91');
    await answer('Take it out');
    expect(sent(app).at(-1)).toEqual({ keep: 'for-days', days: 91, deletes: 1 });
    expect(mailbox()).toHaveTextContent(
      'Saved. Texts are kept for 3 months. The older one is still there until 3 January at least.',
    );
    expect(mailbox()).not.toHaveTextContent('All texts that are still there');
    // This one is long enough for both.
    await choose('730');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mailbox()).toHaveTextContent('All texts that are still there are kept for 2 years.');
  });

  it('does not say that all stay when somebody has chosen the same on another page', async () => {
    const pretend = withTexts([200], 30);
    await openSetUp(pretend);
    pretend.world.of(ZOE).person.textsKeptFor = 91;
    await choose('91');
    expect(mailbox()).toHaveTextContent(
      'Saved. Texts are kept for 3 months. The older one is still there, and goes when Unlisted next looks for old texts.',
    );
  });

  it('does not say either that all stay when the answer about the older ones got lost', async () => {
    const pretend = withTexts([200], 30);
    await openSetUp(pretend);
    // Chosen on another page, so nothing asks here.
    pretend.world.of(ZOE).person.textsKeptFor = 91;
    pretend.behave({ kind: 'loses-answer' }, 'chooseTextsKeptFor');
    await choose('91');
    expect(mailbox()).toHaveTextContent('Saved. Texts are kept for 3 months.');
    expect(mailbox()).not.toHaveTextContent('All texts that are still there');
  });

  it('calls each time what it is', async () => {
    await openSetUp(withTexts([], 730));
    const DAYS = { days: 1, months: 365 / 12, years: 365 };
    const names = [
      ...within(time()).getAllByRole<HTMLOptionElement>('option'),
      // 12 months has a place of its own.
      { value: String(DEFAULT_KEPT_FOR_DAYS), textContent: YEAR.replace('For ', '') },
    ].map(({ value, textContent }) => [Number(value), textContent] as const);
    expect(names.map(([days]) => days)).toEqual([...OTHER_TIMES, DEFAULT_KEPT_FOR_DAYS]);
    for (const [days, name] of names) {
      const [, count, unit] = /^(\d+) (days|months|years)$/.exec(name) ?? [];
      const said = Number(count) * DAYS[unit as keyof typeof DAYS];
      expect(Math.abs(said - days), `${name} are ${String(days)} days`).toBeLessThan(1);
    }
  });

  it('asks once more when one more is too old by then', async () => {
    const pretend = withTexts([40]);
    const app = await openSetUp(pretend);
    await press(OTHER, 'radio');
    await choose('30');
    expect(screen.getByRole('dialog')).toHaveTextContent('It is older than 30 days.');
    pretend.world.of(ZOE).replies = withTexts([40, 41]).world.of(ZOE).replies;
    await answer('Take it out');
    expect(dialog().getByRole('heading')).toHaveTextContent('Take out the texts of 2 replies?');
    expect(screen.getByRole('dialog')).toHaveTextContent('There are more now than a moment ago.');
    expect(stored(pretend)).toBe(365);
    await answer('Take them out');
    expect(sent(app).at(-1)).toMatchObject({ deletes: 2 });
  });

  it('shows a time that is not on the list', async () => {
    await openSetUp(withTexts([], 400));
    expect(radio(OTHER)).toBeChecked();
    expect(time()).toHaveDisplayValue('400 days');
  });

  it.each<[string, Partial<PersonAnswer>]>([
    ['before the set-up is over', { setUp: 'mailbox' }],
    ['when no text is kept', { replyTexts: 'nothing', setUp: 'none' }],
  ])('is not asked %s', async (_when, more) => {
    await openSetUp(atTheMailbox(more));
    expect(mailbox()).not.toHaveTextContent('How long the texts are kept');
  });

  it('is asked as soon as texts are kept again', async () => {
    await openSetUp(atTheMailbox({ replyTexts: 'nothing', setUp: 'none' }));
    await press(/^I add them myself/, 'radio');
    expect(radio(YEAR)).toBeChecked();
  });

  it.each<[KeptFor | undefined, string]>([
    [30, 'The texts are kept for 30 days.'],
    ['until-deleted', 'The texts are kept until the owner of these requests deletes them.'],
    [undefined, 'No text goes until the owner of these requests chooses again.'],
  ])('tells a helper what is chosen, and offers no change: %s', async (keptFor, says) => {
    const pretend = withTexts([], keptFor);
    pretend.world.of(ZOE).person.mayDo = 'manage';
    pretend.world.of(ZOE).person.textsKeptFor = keptFor;
    await openSetUp(pretend);
    expect(mailbox()).toHaveTextContent(says);
    expect(within(mailbox()).queryByRole('radio', { name: YEAR })).toBeNull();
  });

  it('[failure-contract] asks for a new choice when the stored one is damaged', async () => {
    const pretend = withTexts([400]);
    pretend.world.of(ZOE).person.textsKeptFor = undefined;
    await openSetUp(pretend);
    expect(mailbox()).toHaveTextContent('What was chosen here cannot be read any more');
    for (const name of [YEAR, OTHER, KEEP]) expect(radio(name)).not.toBeChecked();
    await press(YEAR, 'radio');
    expect(dialog().getByRole('heading')).toHaveTextContent('Take out the text of 1 reply?');
    await answer('Go back');
    await press(KEEP, 'radio');
    expect(mailbox()).not.toHaveTextContent('cannot be read any more');
    expect(radio(KEEP)).toBeChecked();
  });

  it('[failure-contract] shows what went wrong, and what is still so', async () => {
    const pretend = withTexts([]);
    await openSetUp(pretend);
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'chooseTextsKeptFor');
    await press(KEEP, 'radio');
    expect(within(mailbox()).getByRole('alert')).toHaveTextContent('DATABASE-02');
    expect(radio(YEAR)).toBeChecked();
    expect(mailbox()).not.toHaveTextContent('Saved.');
  });

  it('[failure-contract] looks what is so when only the answer got lost', async () => {
    const pretend = withTexts([]);
    await openSetUp(pretend);
    pretend.behave({ kind: 'loses-answer' }, 'chooseTextsKeptFor');
    await press(KEEP, 'radio');
    expect(within(mailbox()).queryByRole('alert')).toBeNull();
    expect(radio(KEEP)).toBeChecked();

    // How long the older ones stay was in the answer, so the page does not say that.
    pretend.world.of(ZOE).replies = withTexts([400]).world.of(ZOE).replies;
    await press(OTHER, 'radio');
    await choose('91');
    pretend.behave({ kind: 'loses-answer' }, 'chooseTextsKeptFor');
    await answer('Take it out');
    expect(mailbox()).toHaveTextContent(
      'Saved. Texts are kept for 3 months. The older one is still there, and goes when Unlisted next looks for old texts.',
    );
    await press(KEEP, 'radio');

    pretend.behave({ kind: 'no-connection' }, 'chooseTextsKeptFor');
    await press(YEAR, 'radio');
    expect(within(mailbox()).getByRole('alert')).toHaveTextContent(
      'This choice could not be saved',
    );
    expect(radio(KEEP)).toBeChecked();
  });
});
