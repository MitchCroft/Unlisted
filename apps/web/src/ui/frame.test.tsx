import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { OpenPage } from './app-link.js';
import { setNarrow } from './narrow.test-helper.js';
import { Columns, DoorFrame, Frame, type Place } from './frame.js';
import frame from './frame.css?raw';
import { PageTitle } from './page-title.js';
import { Section } from './rows.js';

const places: Place[] = [
  { href: '/', label: 'Overview', icon: 'home', count: '4 to do', badge: '4' },
  {
    href: '/companies',
    label: 'Companies',
    icon: 'list',
    count: '41',
    places: [{ href: '/companies/closed', label: 'Closed', icon: 'closed', count: '1' }],
  },
];
const foot: Place[] = [
  { href: '/messages', label: 'Messages', icon: 'bell', count: '3 unread', badge: '3', top: true },
  { href: '/admin', label: 'Admin', icon: 'shield' },
];

function show(current: string, open = true) {
  return render(
    <OpenPage value={() => undefined}>
      <Frame
        person={{ name: 'Tess Example', role: 'You' }}
        others={[{ href: '/people/ruth', name: 'Ruth Example', says: '1 thing to do' }]}
        places={places}
        foot={foot}
        current={current}
      >
        <Columns
          list={<PageTitle>Settings</PageTitle>}
          pane={{ name: 'Mailbox', back: { href: '/settings', label: 'Settings' }, open }}
        >
          <PageTitle>Mailbox</PageTitle>
          <Section title="Test it">Text</Section>
        </Columns>
      </Frame>
    </OpenPage>,
  );
}
const menus = () => screen.getAllByRole('navigation', { name: 'Main' });
const current = () =>
  menus().map((menu) =>
    within(menu)
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'page')
      .map((link) => link.getAttribute('href')),
  );

beforeEach(() => {
  setNarrow(false);
});

describe('[ui-parts] the frame of a page', () => {
  it('has the places in one menu for a computer and one for a phone, and says where one is', () => {
    show('/');
    expect(menus()).toHaveLength(2);
    expect(current()).toEqual([['/'], ['/']]);
    const [side, bottom] = menus();
    if (side === undefined || bottom === undefined) throw new Error('A menu is missing');
    expect(within(side).getByRole('link', { name: 'Overview 4 to do' })).toBeInTheDocument();
    expect(within(bottom).getByRole('link', { name: 'Overview, 4 to do' })).toBeInTheDocument();
    // A phone has no room for these, so they are on other pages.
    expect(within(bottom).queryByRole('link', { name: /Closed|Admin/ })).toBeNull();
  });

  it('shows on a phone the place that something belongs to', () => {
    show('/companies/closed');
    expect(current()).toEqual([['/companies/closed'], ['/companies']]);
  });

  it('has at the top of a phone what is at the foot of the menu, with its count in words', () => {
    show('/');
    const top = screen.getByRole('banner');
    const link = within(top).getByRole('link', { name: 'Messages, 3 unread' });
    expect(link).toHaveAttribute('href', '/messages');
    expect(within(top).queryByRole('link', { name: 'Admin' })).toBeNull();
  });

  it('lets a phone choose the person in a dialog', () => {
    show('/');
    fireEvent.click(screen.getByRole('button', { name: 'Requests of Tess Example' }));
    const dialog = screen.getByRole('dialog', { name: 'Whose requests?' });
    expect(within(dialog).getByRole('link')).toHaveAttribute('href', '/people/ruth');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Choosing somebody closes it too.
    fireEvent.click(screen.getByRole('button', { name: 'Requests of Tess Example' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('link'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leads past the menu, to what the page is about', () => {
    show('/');
    const first = screen.getAllByRole('link')[0];
    expect(first).toHaveTextContent('Skip to the content');
    const id = first?.getAttribute('href')?.slice(1) ?? '';
    expect(document.getElementById(id)).toBe(screen.getByRole('main'));
  });

  it('has a way back beside what is open, and one main heading', () => {
    show('/settings/mailbox');
    const pane = screen.getByRole('region', { name: 'Mailbox' });
    expect(within(pane).getByRole('link', { name: 'Back to Settings' })).toHaveAttribute(
      'href',
      '/settings',
    );
    const levels = () =>
      screen.getAllByRole('heading').map((heading) => `${heading.tagName} ${heading.textContent}`);
    expect(levels()).toEqual(['H1 Settings', 'H2 Mailbox', 'H3 Test it']);
    // On a phone the list is out of sight while something is open.
    act(() => {
      setNarrow(true);
    });
    expect(levels()).toEqual(['H1 Mailbox', 'H2 Test it']);
  });

  it('shows only the list on a phone while nothing is open', () => {
    setNarrow(true);
    show('/settings', false);
    expect(screen.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      'Settings',
    ]);
  });

  it('is without a menu before somebody is signed in', () => {
    render(
      <DoorFrame>
        <PageTitle lead="With your account">Sign in</PageTitle>
      </DoorFrame>,
    );
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(within(screen.getByRole('main')).getByRole('heading', { level: 1 })).toHaveTextContent(
      'Sign in',
    );
  });
});

describe('[ui-parts] the frame on a phone', () => {
  const block = (width: number) => {
    const found = new RegExp(
      `@media \\(max-width: ${String(width)}px\\) \\{\\n(.*?)\\n\\}`,
      's',
    ).exec(frame);
    if (found?.[1] === undefined) throw new Error('Expected styles for a narrow screen');
    return found[1];
  };

  it('leaves a question in the middle, with no margin of the list', () => {
    const { container } = render(
      <>
        <style>{block(700)}</style>
        <div className="ui-list">
          <p>Text</p>
          <dialog open>Take it back?</dialog>
        </div>
      </>,
    );
    const margin = (name: string) =>
      getComputedStyle(container.querySelector(name) ?? container).getPropertyValue(
        'margin-inline',
      );
    expect([margin('p'), margin('dialog')]).toEqual(['16px', '']);
  });

  it('leaves out the word "Unlisted" when the name of the person needs its room', () => {
    // No layout here. The word goes to a second line, which is out of sight, and the name shrinks first.
    expect(block(1080)).toMatch(
      /\.ui-top > \.ui-brand \{\s*flex-wrap: wrap;\s*min-width: 22px;\s*height: 26px;\s*overflow: hidden;/,
    );
    expect(block(1080)).toMatch(/\.ui-top-person \{[^}]*flex-shrink: 1000;/);
  });
});
