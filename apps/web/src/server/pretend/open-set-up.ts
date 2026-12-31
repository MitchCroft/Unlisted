import { fireEvent, screen, within } from '@testing-library/react';
import type { MailProblem, MailboxAnswer, PersonAnswer } from '@unlisted/core';
import { mailProblemCode } from '@unlisted/core';
import { openApp, settled, type OpenedApp } from './open-app.js';
import { PretendServer } from './pretend-server.js';
import { NOW, ZOE } from './world.js';

/** For the tests of the parts that come after the details: Zoe's set-up, with her details saved. */
export const NO_MAILBOX: MailboxAnswer = {
  state: 'none',
  settings: undefined,
  test: { state: 'never' },
};

export const failed = (
  problem: MailProblem,
  about: 'sending' | 'reading' = 'sending',
): Extract<MailboxAnswer['test'], { state: 'failed' }> => ({
  state: 'failed',
  at: NOW,
  about,
  problem,
  problemCode: mailProblemCode(problem),
});

/** Zoe has agreed, and has no mailbox yet, unless a test says something else. */
export function atTheMailbox(
  more: Partial<PersonAnswer> = {},
  mailbox: MailboxAnswer = NO_MAILBOX,
): PretendServer {
  const pretend = new PretendServer();
  const zoe = pretend.world.of(ZOE);
  Object.assign(zoe.person, { setUp: 'mailbox', ...more });
  zoe.mailbox = mailbox;
  return pretend;
}

export const openSetUp = (pretend: PretendServer): Promise<OpenedApp> =>
  openApp(`/people/${ZOE}/set-up`, pretend);

export const field = (name: string): HTMLElement => screen.getByLabelText(name);
export const type = (name: string, value: string): void => {
  fireEvent.change(field(name), { target: { value } });
};
export async function press(
  name: string | RegExp,
  role: 'button' | 'checkbox' | 'radio' = 'button',
): Promise<void> {
  fireEvent.click(screen.getByRole(role, { name }));
  await settled();
}

/** What a screen reader says about a field: its error and more. */
export function said(name: string): string {
  const ids = field(name).getAttribute('aria-describedby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
}

/** One part of the page, by its title. */
export const part = (title: string): HTMLElement =>
  screen.getByRole('region', { name: new RegExp(`^\\d ${title}`) });
export const step = (name: string): HTMLElement =>
  within(screen.getByRole('navigation', { name: 'Parts of the set-up' })).getByRole('link', {
    name: new RegExp(name),
  });
