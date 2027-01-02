import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Refusal } from '@unlisted/core';
import { settled, type OpenedApp } from '../server/pretend/open-app.js';
import { atTheMailbox, openSetUp, part, press } from '../server/pretend/open-set-up.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { ZOE } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
});

const READ = /^Unlisted reads them/;
const PASTE = /^I add them myself/;
const NONE = /^No text is kept/;
const mailbox = () => part('(Your|The) mailbox');
const radio = (name: RegExp) => within(mailbox()).getByRole('radio', { name });
const sent = ({ changes }: OpenedApp) =>
  changes()
    .filter(({ url }) => url.endsWith('/reply-texts'))
    .map(({ body }) => body);
const dialog = () => within(screen.getByRole('dialog'));
const answer = async (name: string) => {
  await act(async () => {
    fireEvent.click(dialog().getByRole('button', { name }));
    await Promise.resolve();
  });
  await settled();
};
/** With so many texts in place of hers. */
function withTexts(count: number): PretendServer {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  const [first] = of.replies;
  if (first === undefined) throw new Error('There is no reply');
  of.replies = Array.from({ length: count }, (_, at) => ({ ...first, id: `text-${String(at)}` }));
  return pretend;
}

describe('[reply-texts] [onboarding] what becomes of the texts of replies', () => {
  it('can be chosen before there is a mailbox, and is saved at once', async () => {
    const app = await openSetUp(atTheMailbox());
    expect(radio(READ)).toBeChecked();
    await press(PASTE, 'radio');
    expect(sent(app)).toEqual([{ replyTexts: 'pasted' }]);
    expect(radio(PASTE)).toBeChecked();
    expect(mailbox()).toHaveTextContent('Saved.');
    // What was chosen for the mailbox is as it was.
    expect(within(mailbox()).getByLabelText('Mail provider')).toBeVisible();
  });

  it('is in the settings of somebody whose set-up is over', async () => {
    const app = await openSetUp(new PretendServer());
    await press(PASTE, 'radio');
    expect(sent(app)).toEqual([{ replyTexts: 'pasted' }]);
  });

  it('asks with the number before texts are taken out, and no leaves all as it is', async () => {
    const pretend = withTexts(3);
    const app = await openSetUp(pretend);
    await press(NONE, 'radio');
    expect(dialog().getByRole('heading')).toHaveTextContent('Take out the texts of 3 replies?');
    expect(screen.getByRole('dialog')).toHaveTextContent('A backup from before still has them');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('cannot be undone');
    expect(pretend.world.of(ZOE).person.replyTexts).toBe('read-by-the-app');
    await answer('Go back');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(radio(READ)).toBeChecked();

    await press(NONE, 'radio');
    await answer('Take them out');
    expect(sent(app).at(-1)).toEqual({ replyTexts: 'nothing', deletes: 3 });
    expect(radio(NONE)).toBeChecked();
    expect(mailbox()).toHaveTextContent('Saved.');
  });

  it('asks once more when there are others by then', async () => {
    const pretend = withTexts(1);
    const app = await openSetUp(pretend);
    await press(NONE, 'radio');
    expect(dialog().getByRole('heading')).toHaveTextContent('Take out the text of 1 reply?');
    pretend.world.of(ZOE).replies = withTexts(2).world.of(ZOE).replies;
    await answer('Take it out');
    expect(dialog().getByRole('heading')).toHaveTextContent('Take out the texts of 2 replies?');
    expect(screen.getByRole('dialog')).toHaveTextContent('There are more now than a moment ago.');
    await answer('Take them out');
    expect(sent(app).at(-1)).toEqual({ replyTexts: 'nothing', deletes: 2 });
  });

  it('does not ask where no text is there', async () => {
    await openSetUp(withTexts(0));
    await press(NONE, 'radio');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(radio(NONE)).toBeChecked();
  });

  it('offers no reading to somebody who sends by hand without a mailbox', async () => {
    await openSetUp(atTheMailbox());
    await press('I send every letter myself', 'radio');
    expect(within(mailbox()).queryByRole('radio', { name: READ })).toBeNull();
    expect(radio(PASTE)).not.toBeChecked();
    expect(radio(NONE)).not.toBeChecked();
    // Nothing tells Unlisted of a reply then.
    expect(mailbox()).not.toHaveTextContent('shows only that a reply came');
  });

  it('shows a helper what is chosen, and lets only the owner change it', async () => {
    const app = await openSetUp(atTheMailbox({ mayDo: 'manage', replyTexts: 'pasted' }));
    expect(radio(PASTE)).toBeChecked();
    for (const name of [READ, NONE]) expect(radio(name)).toBeDisabled();
    expect(mailbox()).toHaveTextContent('Only the owner of these requests can choose that.');
    expect(sent(app)).toEqual([]);
  });

  it('[failure-contract] asks for a new choice when the stored one is damaged', async () => {
    const pretend = atTheMailbox({ replyTexts: 'nothing' });
    const of = pretend.world.of(ZOE);
    of.choiceIsDamaged = true;
    await openSetUp(pretend);
    expect(mailbox()).toHaveTextContent('What was chosen here cannot be read any more');
    for (const name of [READ, PASTE, NONE]) expect(radio(name)).not.toBeChecked();
    of.choiceIsDamaged = false;
    await press(READ, 'radio');
    expect(mailbox()).not.toHaveTextContent('cannot be read any more');
    expect(radio(READ)).toBeChecked();
  });

  it('[failure-contract] shows what went wrong, and what is still so', async () => {
    const pretend = atTheMailbox();
    await openSetUp(pretend);
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'chooseReplyTexts');
    await press(PASTE, 'radio');
    expect(within(mailbox()).getByRole('alert')).toHaveTextContent('DATABASE-02');
    expect(radio(READ)).toBeChecked();
    const refusal = { reason: 'only-the-owner', details: {} } as unknown as Refusal;
    pretend.behave({ kind: 'refuses', refusal }, 'chooseReplyTexts');
    await press(PASTE, 'radio');
    expect(within(mailbox()).getByRole('alert')).toHaveTextContent(
      'This choice could not be saved',
    );
  });

  it('[failure-contract] looks what is so when only the answer got lost', async () => {
    const pretend = atTheMailbox();
    await openSetUp(pretend);
    pretend.behave({ kind: 'no-connection' }, 'chooseReplyTexts');
    pretend.world.of(ZOE).person.replyTexts = 'pasted';
    await press(PASTE, 'radio');
    expect(within(mailbox()).queryByRole('alert')).toBeNull();
    expect(radio(PASTE)).toBeChecked();
  });

  it('[failure-contract] does not take a damaged choice for saved when the answer got lost', async () => {
    const pretend = atTheMailbox({ replyTexts: 'nothing' });
    const of = pretend.world.of(ZOE);
    of.choiceIsDamaged = true;
    of.replies = [];
    await openSetUp(pretend);
    pretend.behave({ kind: 'no-connection' }, 'chooseReplyTexts');
    await press(NONE, 'radio');
    expect(mailbox()).not.toHaveTextContent('Saved.');
    expect(within(mailbox()).getByRole('alert')).toHaveTextContent(
      'This choice could not be saved',
    );
    expect(mailbox()).toHaveTextContent('What was chosen here cannot be read any more');

    pretend.behave({ kind: 'loses-answer' }, 'chooseReplyTexts');
    await press(NONE, 'radio');
    expect(mailbox()).toHaveTextContent('Saved.');
    expect(radio(NONE)).toBeChecked();
  });

  it('says what each way does, with a mailbox and without one', async () => {
    await openSetUp(atTheMailbox());
    expect(mailbox()).toHaveTextContent(
      /I add them myself ?Unlisted shows that a reply came\. You can copy its text here from your mailbox\./,
    );
    expect(mailbox()).toHaveTextContent(
      /No text is kept ?Unlisted shows only that a reply came\. You read it in your mailbox\./,
    );
    await press('I send every letter myself', 'radio');
    expect(mailbox()).toHaveTextContent(
      /I add them myself ?You add each answer to its request, and its text stays here\./,
    );
    expect(mailbox()).toHaveTextContent(
      /No text is kept ?You can still add an answer.*Its text is not kept\./,
    );
  });

  /** Lets the answer of one route wait until somebody lets it go on. */
  function holding(pretend: PretendServer, part: string): () => Promise<void> {
    let go: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (go = resolve));
    const { fetch } = pretend;
    const held: typeof fetch = async (url, init) => {
      const answer = await fetch(url, init);
      if (init.method !== 'GET' && url.endsWith(part)) await gate;
      return answer;
    };
    Object.assign(pretend, { fetch: held });
    return async () => {
      go();
      await settled();
    };
  }
  const NAME = 'Zoe Another-Example';
  const rename = async () => {
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: NAME } });
    await press(/^Save/);
  };

  it('keeps what another part saved while this choice was on its way', async () => {
    const pretend = new PretendServer();
    const go = holding(pretend, '/reply-texts');
    await openSetUp(pretend);
    await press(PASTE, 'radio');
    await rename();
    expect(pretend.world.of(ZOE).person.details?.name).toBe(NAME);
    await go();
    expect(radio(PASTE)).toBeChecked();
    expect(screen.getByLabelText('Full name')).toHaveValue(NAME);
  });

  it('stays when the answer to another part is older than it', async () => {
    const pretend = new PretendServer();
    const go = holding(pretend, '/details');
    await openSetUp(pretend);
    await rename();
    await press(PASTE, 'radio');
    expect(radio(PASTE)).toBeChecked();
    await go();
    expect(screen.getByLabelText('Full name')).toHaveValue(NAME);
    expect(radio(PASTE)).toBeChecked();
  });
});
