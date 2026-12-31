import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useContext, useState, type ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
function Form({ title = 'Form' }: { readonly title?: string }): ReactElement {
  const openPage = useContext(OpenPage);
  const [text, setText] = useState('');
  useUnsaved(text !== '');
  return (
    <>
      <PageTitle>{title}</PageTitle>
      <AppLink href="/people/ben">Ben link</AppLink>
      <AppLink href="/form">Form link</AppLink>
      <AppLink href="/form/ann">Ann form</AppLink>
      <AppLink href="/form/ben">Ben form</AppLink>
      <AppLink href="/letters/two">Second letter</AppLink>
      {/* Nobody says that this one is not saved. */}
      <input aria-label="Note" />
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
  {
    address: '/form/:person',
    title: 'Form',
    show: ({ person }) => <Form title={`Form of ${person ?? ''}`} />,
  },
  {
    address: '/letters/:letter',
    title: 'Letter',
    beside: true,
    show: ({ letter }) => (
      <Columns
        list={<PageTitle>Letters</PageTitle>}
        pane={{ name: 'x', back: { href: '/letters', label: 'x' }, open: true }}
      >
        <Form title={`Letter ${letter ?? ''}`} />
      </Columns>
    ),
  },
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
/**
 * Lets the browser finish what it began. One step can bring about another, and each takes a turn or two of
 * its own, so this counts turns: on a busy machine a fixed time could be over before they come.
 */
const settled = async () => {
  for (let turn = 0; turn < 15; turn += 1) await new Promise((resolve) => setTimeout(resolve, 1));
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
    await settled();
  });
};
const type = (text: string) => {
  fireEvent.change(screen.getByLabelText('Text'), { target: { value: text } });
};
const content = () => screen.getByRole('main');
const question = () => screen.queryByRole('dialog', { name: 'Leave without saving?' });
const expectPage = (title: string, tab: string, path: string) => {
  expect(screen.getByRole('heading', { name: title })).toHaveFocus();
  expect(document.title).toBe(`${tab} - Unlisted`);
  expect(window.location.pathname).toBe(path);
};

beforeEach(() => {
  setNarrow(false);
});

describe('[ui-pages] the page of an address', () => {
  it('is there when the address is opened directly, with the focus on its title', () => {
    start('/people/ben');
    expectPage('Person ben', 'Person', '/people/ben');
  });

  it('opens by a click, without loading the app again, and at its top', () => {
    start('/');
    content().scrollTop = 300;
    const entries = window.history.length;
    click('Ben link');
    expectPage('Person ben', 'Person', '/people/ben');
    expect(content().scrollTop).toBe(0);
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

  it('comes back where somebody left it, and not where the page between was', async () => {
    start('/');
    content().scrollTop = 300;
    click('Ben link');
    content().scrollTop = 80;
    const focused = vi.spyOn(HTMLElement.prototype, 'focus');
    await go(-1);
    expect(content().scrollTop).toBe(300);
    await go(1);
    expect(content().scrollTop).toBe(80);
    // The focus alone would move the page to its title.
    for (const call of focused.mock.calls) expect(call).toEqual([{ preventScroll: true }]);
    focused.mockRestore();
    expectPage('Person ben', 'Person', '/people/ben');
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

  it.each([
    ['another page of the same screen', '/form/ann', 'Ben form', 'Form of ann'],
    ['something else beside the same list', '/letters/one', 'Second letter', 'Letter one'],
  ])(
    'tells a screen reader of its title after a step back from %s',
    async (_what, address, link, title) => {
      start(address);
      click(link);
      const heard: string[] = [];
      const hear = ({ target }: FocusEvent) => {
        if (target instanceof HTMLElement) heard.push(target.textContent);
      };
      document.addEventListener('focusin', hear);
      await go(-1);
      document.removeEventListener('focusin', hear);
      expect(heard).toEqual([title]);
      expect(screen.getByRole('heading', { name: title })).toHaveFocus();
    },
  );

  it('starts anew for another person, with nothing in it of the one before', () => {
    start('/form/ann');
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'about Ann' } });
    click('Ben form');
    expectPage('Form of ben', 'Form', '/form/ben');
    expect(screen.getByLabelText('Note')).toHaveValue('');
  });

  it('has the focus on its content while it shows no title', () => {
    start('/loading');
    expect(screen.getByTestId('content')).toHaveFocus();
  });

  it('keeps the frame and the list while something opens beside it', () => {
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

  it('does not move the list while something opens beside it', async () => {
    start('/settings');
    const list = screen.getByRole('heading', { name: 'Settings' }).closest('.ui-list');
    const pane = screen.getByRole('region', { name: 'x' });
    if (list === null) throw new Error('The list is missing');
    list.scrollTop = 500;
    pane.scrollTop = 200;
    click('Mail link');
    expect([list.scrollTop, pane.scrollTop]).toEqual([500, 0]);
    await go(-1);
    expect([list.scrollTop, pane.scrollTop]).toEqual([500, 200]);
    expectPage('Settings', 'Settings', '/settings');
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
      await settled();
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

  it('is asked about each time somebody goes back, and not only once', async () => {
    await typeInForm();
    await go(-1);
    press('Leave without saving');
    await waitFor(() => {
      expectPage('Start', 'Start', '/');
    });
    await go(1);
    type('made-up text');
    await go(-1);
    expect(question()).toBeInTheDocument();
    expectForm();
  });

  it.each([
    ['another person', '/form/ann', 'Ben form', 'Form of ben'],
    ['something else beside the same list', '/letters/one', 'Second letter', 'Letter two'],
  ])('is never in the form for %s', async (_what, address, link, title) => {
    start(address);
    type('made-up text');
    click(link);
    press('Leave without saving');
    expect(screen.getByRole('heading', { name: title })).toHaveFocus();
    expect(screen.getByLabelText('Text')).toHaveValue('');
    // The other way round too, with the back button.
    type('made-up text');
    await go(-1);
    press('Leave without saving');
    await waitFor(() => {
      expect(window.location.pathname).toBe(address);
    });
    expect(question()).toBeNull();
    expect(screen.getByLabelText('Text')).toHaveValue('');
  });

  it('is counted right after a step to a place on the page', async () => {
    await typeInForm();
    await act(async () => {
      window.location.hash = 'more';
      await settled();
    });
    await go(-2);
    expect(question()).toBeInTheDocument();
    expectForm();
    expect(window.location.hash).toBe('#more');
  });

  it('is not left either on the way back to a place on another page', async () => {
    start('/');
    click('Ben link');
    await act(async () => {
      click('Mail link');
      await settled();
    });
    click('Form link');
    type('made-up text');
    await go(-1);
    expect(question()).toBeInTheDocument();
    expectForm();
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
    // The browser asks if this gives anything.
    const asks = () => window.onbeforeunload?.(document.createEvent('BeforeUnloadEvent')) === true;
    expect(window.onbeforeunload).toBeNull();
    await typeInForm();
    expect(asks()).toBe(true);
    type('');
    expect(asks()).toBe(false);
    type('again');
    expect(asks()).toBe(true);
    click('Ben link');
    press('Leave without saving');
    expect(asks()).toBe(false);
  });
});
