import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormAnswer, Refusal, RequestAnswer } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NOW, ZOE, refOf } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const pane = () => screen.getByRole('region', { name: 'The company you chose' });
const inPane = () => within(pane());
const press = async (name: string | RegExp) => {
  fireEvent.click(inPane().getByRole('button', { name }));
  await settled();
};
const PAGE = { name: /^Open their form/ };

/** The request with a form, with something else about the form or about the request. */
function withForm(form: Partial<FormAnswer> = {}, more: Partial<RequestAnswer> = {}) {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  of.requests = of.requests.map((one) =>
    one.ref === refOf(2) && one.form !== undefined
      ? { ...one, form: { ...one.form, ...form }, ...more }
      : one,
  );
  return pretend;
}
const open = (pretend = new PretendServer()) =>
  openApp(`/people/${ZOE}/companies/${refOf(2)}`, pretend);

describe('[form] the form of a company', () => {
  it('opens only by a press, in a new tab, at exactly the address, with its domain shown', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await open();
    const link = inPane().getByRole('link', PAGE);
    expect(link).toHaveAttribute('href', 'https://example.org/made-up-form');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveAccessibleName(/opens in a new tab/);
    expect(pane()).toHaveTextContent('Its page is on example.org.');
    expect(opened).not.toHaveBeenCalled();
    opened.mockRestore();
  });

  it('shows where an address really leads that looks like another', async () => {
    await open(withForm({ page: 'https://good.example@bad.example/form' }));
    expect(pane()).toHaveTextContent('Its page is on bad.example.');
  });

  it.each(['', 'http://example.org/form', 'javascript:alert(1)', 'not an address'])(
    'has no link where there is no safe page: "%s"',
    async (page) => {
      await open(withForm({ page }));
      expect(inPane().queryByRole('link', PAGE)).toBeNull();
      expect(pane()).toHaveTextContent('Unlisted knows no page for this form');
      expect(inPane().getByRole('button', { name: 'I submitted it' })).toBeVisible();
    },
  );

  it('has each thing to enter with a button of its own to copy it', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    await open();
    expect(pane()).toHaveTextContent('It asks for a name and an email address.');
    for (const [name, text] of [
      ['Name', 'Zoe Example'],
      ['Email address', 'zoe@example.org'],
      ['Your request', 'Please delete what you hold about me.'],
    ] as const) {
      await press(`Copy ${name}`);
      expect(writeText).toHaveBeenLastCalledWith(text);
    }
    expect(pane()).toHaveTextContent('Leave out whatever else it asks for');
  });

  it('says so where nobody can know what to enter', async () => {
    await open(withForm({ enter: [], text: undefined, asksFor: '' }));
    expect(pane()).toHaveTextContent('Unlisted has nothing to copy for this form.');
    expect(inPane().queryByRole('button', { name: /^Copy/ })).toBeNull();
  });

  it('is for helpers too, and not for somebody who may only look', async () => {
    const pretend = withForm();
    pretend.world.of(ZOE).person.mayDo = 'manage';
    const { unmount } = await open(pretend);
    expect(inPane().getByRole('button', { name: 'I submitted it' })).toBeVisible();
    unmount();
    pretend.world.of(ZOE).person.mayDo = 'view';
    await open(pretend);
    expect(inPane().queryByRole('link', PAGE)).toBeNull();
    expect(inPane().queryByRole('button', { name: 'I submitted it' })).toBeNull();
    expect(pane()).not.toHaveTextContent('zoe@example.org');
  });
});

describe('[form] what somebody says about a form', () => {
  it('notes that it was submitted, about the form on the screen', async () => {
    const { changes } = await open();
    await press('I submitted it');
    expect(changes()).toEqual([
      expect.objectContaining({
        url: `/api/people/${ZOE}/requests/${refOf(2)}/form-submitted`,
        body: { fingerprint: 'form-1' },
      }),
    ]);
    expect(pane()).toHaveTextContent('Form submitted and waiting');
    expect(inPane().queryByRole('button', { name: 'I submitted it' })).toBeNull();
    expect(screen.getByText('It is noted that the form was submitted.')).toBeVisible();
  });

  it.each([
    ['It asks for my ID', 'demands-id', 'They ask for an identity document'],
    ['It does not work', 'broken', 'This form is on hold'],
    ['It asks for more than I want to give', 'asks-for-more', 'This form is on hold'],
  ])('notes a problem: %s', async (name, problem, then) => {
    const { changes } = await open();
    await press(name);
    expect(changes()).toEqual([
      expect.objectContaining({
        url: `/api/people/${ZOE}/requests/${refOf(2)}/form-problem`,
        body: { problem, fingerprint: 'form-1' },
      }),
    ]);
    expect(inPane().getByRole('heading', { name: then })).toBeVisible();
  });

  it('does not offer a second time that it asks for ID', async () => {
    await open(withForm({ canDemandId: false }));
    expect(inPane().queryByRole('button', { name: /ID$/ })).toBeNull();
    expect(pane()).toHaveTextContent('It is noted already that this form asks for ID.');
  });

  it.each([
    ['broken', 'It does not work', 'They were told already that this form does not work.'],
    [
      'asks-for-more',
      'It asks for more than I want to give',
      'They were told already that this form asks for too much.',
    ],
  ] as const)('does not offer what they were told already: %s', async (told, name, says) => {
    await open(withForm({ toldThem: [told] }));
    expect(inPane().queryByRole('button', { name })).toBeNull();
    expect(pane()).toHaveTextContent(says);
    expect(inPane().getAllByRole('button', { name: /^It (does not|asks for)/ })).toHaveLength(2);
  });

  it('can be tried again', async () => {
    const { changes } = await open();
    await press('It does not work');
    await press('Try the form again');
    expect(changes().at(-1)?.body).toEqual({ problem: 'try-again', fingerprint: 'held-1' });
    expect(inPane().getByRole('link', PAGE)).toBeVisible();
  });

  it('says that a form is gone', async () => {
    await open(withForm({}, { form: undefined }));
    expect(pane()).toHaveTextContent('The form cannot be shown right now');
    expect(inPane().queryByRole('button', { name: 'I submitted it' })).toBeNull();
    expect(pane()).not.toHaveTextContent('still being built');
  });

  it.each([
    [{ reason: 'letters-changed', details: {} }, 'Something changed since this page was opened'],
    [{ reason: 'letters-on-their-way', details: {} }, 'Letters are on their way right now'],
    [{ reason: 'wait', details: { seconds: 90 } }, 'Try again in 2 minutes'],
  ] satisfies [Refusal, string][])('says why it is not noted: %s', async (refusal, says) => {
    const pretend = withForm();
    pretend.behave({ kind: 'refuses', refusal }, 'sayFormSubmitted');
    await open(pretend);
    await press('I submitted it');
    expect(inPane().getByRole('alert')).toHaveTextContent('It is not noted');
    expect(inPane().getByRole('alert')).toHaveTextContent(says);
  });

  it('[failure-contract] does not say that it is not noted when only the answer got lost', async () => {
    const pretend = withForm();
    pretend.behave({ kind: 'no-connection' }, 'sayFormSubmitted');
    await open(pretend);
    await press('I submitted it');
    expect(inPane().getByRole('alert')).toHaveTextContent(
      'Unlisted does not know whether that is noted',
    );
    expect(pane()).not.toHaveTextContent('It is not noted');
  });

  it.each(['I submitted it', 'It does not work'])(
    '[failure-contract] asks by itself what became of it when the answer got lost: %s',
    async (name) => {
      const pretend = withForm();
      const of = pretend.world.of(ZOE);
      of.takesLong = true;
      for (const route of ['sayFormSubmitted', 'reportForm'] as const) {
        pretend.behave({ kind: 'loses-answer' }, route);
      }
      await open(pretend);
      await press(name);
      expect(inPane().getByRole('alert')).toHaveTextContent('does not know whether');
      of.finishWork?.();
      vi.advanceTimersByTime(5000);
      await settled();
      expect(inPane().queryByRole('button', { name })).toBeNull();
      expect(inPane().queryByRole('alert')).toBeNull();
    },
  );

  it('says that it did not work, and keeps the form', async () => {
    const pretend = withForm();
    const of = pretend.world.of(ZOE);
    of.cannotAct = true;
    of.actEnds = { outcome: 'This did not work. Try it again.' };
    await open(pretend);
    await press('I submitted it');
    expect(inPane().getByRole('alert')).toHaveTextContent('This did not work. Try it again.');
    expect(inPane().getByRole('button', { name: 'I submitted it' })).toBeEnabled();
  });
});
