import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useContext, useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLink, Button, Columns, DoorFrame, Frame, OpenPage, PageTitle } from '../ui/index.js';
import { setNarrow } from '../ui/narrow.test-helper.js';
import { Pages, type Screen } from './pages.js';
import { useUnsaved } from './unsaved.js';

const page = (title: string) => (
  <DoorFrame>
    <PageTitle>{title}</PageTitle>
    <AppLink href="/">Start link</AppLink>
    <AppLink href="/people/ben">Ben link</AppLink>
    <AppLink href="/people/ben#mail">Mail link</AppLink>
    <AppLink href="/form">Form link</AppLink>
    <AppLink href="/nowhere">Lost link</AppLink>
  </DoorFrame>
);
const settings = (section?: string) => (
  <Frame
    person={{ name: 'Tess Example', role: 'You' }}
    others={[]}
    places={[]}
    foot={[{ href: '/settings/mail', label: 'Mail link', icon: 'settings' }]}
    current="/settings"
  >
    <Columns
      list={<PageTitle>Settings</PageTitle>}
      pane={{ name: 'x', back: { href: '/settings', label: 'x' }, open: section !== undefined }}
    >
      <PageTitle>{section ?? 'First section'}</PageTitle>
    </Columns>
  </Frame>
);

/** A form that keeps what is typed until somebody saves it, and then goes on by itself. */
function Form(): ReactElement {
  const openPage = useContext(OpenPage);
  const [text, setText] = useState('');
  useUnsaved(text !== '');
  return (
    <>
      {page('Form')}
      <input
        aria-label="Text"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      <Button
        onClick={() => {
          setText('');
          openPage?.('/people/ben');
        }}
      >
        Save
      </Button>
      <Button onClick={() => openPage?.('https://example.net/')}>Elsewhere</Button>
    </>
  );
}

const screens: Screen[] = [
  { address: '/', title: 'Start', show: () => page('Start') },
  {
    address: '/people/:person',
    title: 'Person',
    show: ({ person }) => page(`Person ${person ?? ''}`),
  },
  { address: '/form', title: 'Form', show: () => <Form /> },
  { address: '/settings', title: 'Settings', show: () => settings() },
  { address: '/settings/mail', title: 'Mail', beside: true, show: () => settings('Mail') },
  {
    address: '/loading',
    title: 'Loading',
    show: () => (
      <main tabIndex={-1} data-testid="content">
        <AppLink href="/">Start link</AppLink>
      </main>
    ),
  },
];

function start(address: string) {
  window.history.pushState(null, '', address);
  return render(
    <StrictMode>
      <Pages screens={screens} />
    </StrictMode>,
  );
}
const click = (name: string) => {
  fireEvent.click(screen.getByRole('link', { name }));
};
const press = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
};
/** The browser goes back or forward a little later, as after a press on its button. */
const go = async (steps: number) => {
  await act(async () => {
    const moved = new Promise((resolve) => {
      window.addEventListener('popstate', resolve, { once: true });
    });
    window.history.go(steps);
    await moved;
    // Taking a step back is a step of its own.
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
};
const type = (text: string) => {
  fireEvent.change(screen.getByLabelText('Text'), { target: { value: text } });
};
const question = () => screen.queryByRole('dialog', { name: 'Leave without saving?' });
const expectPage = (title: string, tab: string, path: string) => {
  expect(screen.getByRole('heading', { name: title })).toHaveFocus();
  expect(document.title).toBe(`${tab} - Unlisted`);
  expect(window.location.pathname).toBe(path);
};

beforeEach(() => {
  setNarrow(false);
});
afterEach(() => {
  document.documentElement.scrollTop = 0;
});

describe('[ui-pages] the page of an address', () => {
  it('is there when the address is opened directly, with the focus on its title', () => {
    start('/people/ben');
    expectPage('Person ben', 'Person', '/people/ben');
  });

  it('opens by a click, without loading the app again, and at its top', () => {
    start('/');
    document.documentElement.scrollTop = 300;
    const entries = window.history.length;
    click('Ben link');
    expectPage('Person ben', 'Person', '/people/ben');
    expect(document.documentElement.scrollTop).toBe(0);
    expect(window.history.length).toBe(entries + 1);
  });

  it('comes back with the back and forward buttons of the browser', async () => {
    start('/');
    click('Ben link');
    click('Form link');
    await go(-1);
    expectPage('Person ben', 'Person', '/people/ben');
    await go(-1);
    expectPage('Start', 'Start', '/');
    await go(2);
    expectPage('Form', 'Form', '/form');
  });

  it('stays where the browser scrolled to on the way back, as on a phone', async () => {
    start('/');
    click('Ben link');
    const focused = vi.spyOn(HTMLElement.prototype, 'focus');
    document.documentElement.scrollTop = 300;
    await go(-1);
    expect(focused).toHaveBeenLastCalledWith({ preventScroll: true });
    focused.mockRestore();
    expectPage('Start', 'Start', '/');
    expect(document.documentElement.scrollTop).toBe(300);
  });

  it('gets the focus again when somebody opens it once more, and is once in the history', () => {
    start('/people/ben');
    const entries = window.history.length;
    screen.getByRole('link', { name: 'Ben link' }).focus();
    click('Ben link');
    expectPage('Person ben', 'Person', '/people/ben');
    expect(window.history.length).toBe(entries);
  });

  it.each([{ ctrlKey: true }, { metaKey: true }])(
    'leaves a click with %o to the browser',
    (keys) => {
      start('/');
      // jsdom cannot open a tab, and must not try.
      const left = vi.fn((event: Event) => {
        const own = !event.defaultPrevented;
        event.preventDefault();
        return own;
      });
      window.addEventListener('click', left, { once: true });
      fireEvent.click(screen.getByRole('link', { name: 'Ben link' }), keys);
      expect(left).toHaveReturnedWith(true);
      expect(screen.getByRole('heading', { name: 'Start' })).toBeInTheDocument();
      expect(window.location.pathname).toBe('/');
    },
  );

  it('has the focus on its content while it shows no title', () => {
    start('/loading');
    expect(screen.getByTestId('content')).toHaveFocus();
  });

  it('keeps the frame that the next page has too, so that the menu stays as it is', () => {
    start('/settings');
    const [menu] = screen.getAllByRole('navigation', { name: 'Main' });
    click('Mail link');
    expect(screen.getAllByRole('navigation', { name: 'Main' })[0]).toBe(menu);
  });
});

describe('[ui-pages] the title that gets the focus', () => {
  it('is the one of the list, unless the address opens something beside it', () => {
    start('/settings');
    expectPage('Settings', 'Settings', '/settings');
    click('Mail link');
    expectPage('Mail', 'Mail', '/settings/mail');
  });

  it('is never in the part that a phone does not show', async () => {
    setNarrow(true);
    start('/settings');
    click('Mail link');
    expectPage('Mail', 'Mail', '/settings/mail');
    await go(-1);
    expectPage('Settings', 'Settings', '/settings');
  });
});

describe('[ui-pages] an address that no screen has', () => {
  it('shows a page that says so and leads back', () => {
    start('/nowhere');
    expectPage('This page does not exist', 'This page does not exist', '/nowhere');
    click('Go to the start page');
    expectPage('Start', 'Start', '/');
  });

  it('says so after a click on a link in the app too', () => {
    start('/');
    click('Lost link');
    expectPage('This page does not exist', 'This page does not exist', '/nowhere');
  });

  it('repeats nothing of the address, and has no link that leads to another server', () => {
    start(`${window.location.origin}//example.net/made-up-marker?made-up-marker`);
    expect(screen.getByRole('heading', { name: 'This page does not exist' })).toHaveFocus();
    expect(document.documentElement.innerHTML).not.toMatch(/made-up-marker|example\.net/);
    for (const link of screen.getAllByRole<HTMLAnchorElement>('link')) {
      expect(link.origin).toBe(window.location.origin);
    }
  });

  it('is not opened if it is on another server', () => {
    start('/form');
    const entries = window.history.length;
    press('Elsewhere');
    expect(screen.getByRole('heading', { name: 'Form' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/form');
    expect(window.history.length).toBe(entries);
  });
});

describe('[ui-pages] a place on the page that is open', () => {
  it('is left to the browser, and the page stays as it is', async () => {
    start('/');
    click('Ben link');
    const link = screen.getByRole('link', { name: 'Mail link' });
    link.focus();
    await act(async () => {
      fireEvent.click(link);
      await waitFor(() => {
        expect(window.location.hash).toBe('#mail');
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    // The browser moves the focus along, so the app must not take it to the title.
    expect(link).toHaveFocus();
    await go(-1);
    expect(link).toHaveFocus();
    expect(window.location.hash).toBe('');
    await go(-1);
    expectPage('Start', 'Start', '/');
  });
});

describe('[ui-pages] something that is not saved', () => {
  async function typeInForm(): Promise<void> {
    start('/');
    click('Form link');
    type('made-up text');
    await Promise.resolve();
  }
  const expectForm = () => {
    expect(window.location.pathname).toBe('/form');
    expect(screen.getByLabelText('Text')).toHaveValue('made-up text');
  };

  it('stays when somebody clicks on a link and then goes back to the form', async () => {
    await typeInForm();
    click('Ben link');
    expect(question()).toBeInTheDocument();
    expectForm();
    press('Go back');
    expect(question()).toBeNull();
    expectForm();
    click('Ben link');
    press('Leave without saving');
    expectPage('Person ben', 'Person', '/people/ben');
    expect(question()).toBeNull();
  });

  it('stays when somebody presses the back button of the browser', async () => {
    await typeInForm();
    await go(-1);
    expect(question()).toBeInTheDocument();
    expectForm();
    press('Go back');
    expectForm();
    // Once more, and this time for good.
    await go(-1);
    press('Leave without saving');
    await waitFor(() => {
      expectPage('Start', 'Start', '/');
    });
    expect(question()).toBeNull();
    await go(1);
    expect(screen.getByLabelText('Text')).toHaveValue('');
  });

  it('is counted right after a step to a place on the page', async () => {
    await typeInForm();
    await act(async () => {
      window.location.hash = 'more';
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await go(-2);
    expect(question()).toBeInTheDocument();
    expectForm();
    expect(window.location.hash).toBe('#more');
  });

  it('asks nothing once it is saved, also if the next page opens at once', async () => {
    await typeInForm();
    press('Save');
    expect(question()).toBeNull();
    expectPage('Person ben', 'Person', '/people/ben');
  });

  it('asks nothing about the page that is open already', async () => {
    await typeInForm();
    click('Form link');
    expect(question()).toBeNull();
    expectForm();
  });

  it('makes the browser ask before the tab closes, and only then', async () => {
    const closes = () =>
      window.dispatchEvent(new Event('beforeunload', { cancelable: true, bubbles: false }));
    await typeInForm();
    expect(closes()).toBe(false);
    type('');
    expect(closes()).toBe(true);
    type('again');
    expect(closes()).toBe(false);
    click('Ben link');
    press('Leave without saving');
    expect(closes()).toBe(true);
  });
});
