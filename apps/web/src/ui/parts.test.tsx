import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { SyntheticEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AppLink, OpenPage } from './app-link.js';
import { Button } from './button.js';
import { DataTable } from './data-table.js';
import { Note, Said, useSaid } from './note.js';
import { PageTitle } from './page-title.js';
import { Card, Details, Facts, Row, RowGroup, Rows, Section, Topic } from './rows.js';
import { Empty, Loading } from './states.js';
import { StatusLabel } from './status-label.js';
import { texts } from './texts.js';
import base from './base.css?raw';
import parts from './parts.css?raw';
import timeline from './timeline.css?raw';

describe('[ui-parts] buttons and links', () => {
  it('leads to the reason when it is off because of something, and does nothing else', () => {
    const [pressed, sent] = [
      vi.fn(),
      vi.fn((event: SyntheticEvent) => {
        event.preventDefault();
      }),
    ];
    render(
      <form onSubmit={sent}>
        <div id="why" tabIndex={-1}>
          The town is missing.
        </div>
        <Button type="submit" onClick={pressed} offBecause="why">
          Finish
        </Button>
      </form>,
    );
    const button = screen.getByRole('button', { name: 'Finish' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAccessibleDescription('The town is missing.');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(pressed).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
    expect(screen.getByText('The town is missing.')).toHaveFocus();
  });

  it('press only what is not switched off, and send no form by accident', () => {
    const pressed = vi.fn();
    render(
      <>
        <Button onClick={pressed} icon="plus">
          Add a way
        </Button>
        <Button onClick={pressed} disabled>
          Later
        </Button>
      </>,
    );
    const button = screen.getByRole('button', { name: 'Add a way' });
    expect(button).toHaveAttribute('type', 'button');
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it('open a page of the app without loading it again, and leave the rest to the browser', () => {
    const open = vi.fn();
    render(
      <OpenPage value={open}>
        <AppLink href="/settings">Settings</AppLink>
        <AppLink href="https://example.org/remove" outside>
          Their form
        </AppLink>
      </OpenPage>,
    );
    const link = screen.getByRole('link', { name: 'Settings' });
    expect(fireEvent.click(link)).toBe(false);
    expect(open).toHaveBeenCalledWith('/settings');
    // With these keys, a browser opens the link in another tab or window.
    const stop = (event: Event) => {
      event.preventDefault();
    };
    window.addEventListener('click', stop);
    for (const key of ['ctrlKey', 'metaKey', 'shiftKey']) fireEvent.click(link, { [key]: true });
    const form = screen.getByRole('link', { name: 'Their form (opens in a new tab)' });
    fireEvent.click(form);
    window.removeEventListener('click', stop);
    expect(open).toHaveBeenCalledTimes(1);
    expect(form).toHaveAttribute('target', '_blank');
    expect(form).toHaveAttribute('rel', 'noopener noreferrer');
  });
});

describe('[safe-links] an address that comes from outside', () => {
  const LEADS_AWAY = [
    'javascript:alert(1)',
    ' java\tscript:alert(1)',
    'data:text/html,made-up',
    'file:///etc/hostname',
    'made-up-program:open',
    'mailto:alex@example.org',
    '',
    'https://',
  ];

  it.each([...LEADS_AWAY, '/form', '//example.org/form', 'example.org/form'])(
    'shows only the words when it is no web address: %j',
    (href) => {
      render(
        <AppLink href={href} outside>
          Their form
        </AppLink>,
      );
      expect(document.querySelector('a')).toBeNull();
      expect(document.body).toHaveTextContent(/^Their form$/);
    },
  );

  it.each([
    ...LEADS_AWAY,
    'https://example.org/',
    '//example.org/',
    '/\\example.org/',
    '/\t/example.org/',
    'settings',
  ])('shows only the words when it should be a page of the app and is none: %j', (href) => {
    const open = vi.fn();
    render(
      <OpenPage value={open}>
        <AppLink href={href}>Settings</AppLink>
      </OpenPage>,
    );
    expect(document.querySelector('a')).toBeNull();
    fireEvent.click(screen.getByText('Settings'));
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['/', '/settings/mailbox?from=1#top', '#top'])('leads on within the app: %s', (href) => {
    render(<AppLink href={href}>Settings</AppLink>);
    expect(screen.getByRole('link')).toHaveAttribute('href', href);
  });

  it.each(['https://example.org/remove?a=1', 'http://example.org/remove'])(
    'leads to a page of somebody else: %s',
    (href) => {
      render(
        <AppLink href={href} outside>
          Their form
        </AppLink>,
      );
      expect(screen.getByRole('link')).toHaveAttribute('href', href);
    },
  );
});

describe('[ui-parts] cards and rows', () => {
  it('lead on, do something, or only tell', () => {
    const pressed = vi.fn();
    render(
      <Rows>
        <Row href="/one" title="Check 12 letters" text="Nothing goes yet." icon="letter" />
        <Row onPress={pressed} title="Write more now" end="On" current />
        <Row title="Mail server" text="mail.example.org" />
      </Rows>,
    );
    const rows = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(screen.getByRole('link')).toHaveAccessibleName('Check 12 letters Nothing goes yet.');
    const button = screen.getByRole('button');
    expect(button).toHaveAttribute('aria-current', 'true');
    fireEvent.click(button);
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it('can be a group, whose heading says how many there are', () => {
    render(
      <RowGroup title="Needs you" icon="needsYou" count={2}>
        <Row href="/one" title="One" compact />
        <Row href="/two" title="Two" end="Refused" needsYou compact />
      </RowGroup>,
    );
    const group = screen.getByRole('region', { name: 'Needs you 2' });
    expect(within(group).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Two Refused' })).toBeInTheDocument();
  });

  it('have a heading of their own, facts in pairs, and details that open', () => {
    render(
      <Section title="Sign-in service">
        <Card>
          <Facts facts={[{ name: 'Client ID', value: 'unlisted' }]} />
        </Card>
        <Details summary="Details for experts">Reference</Details>
      </Section>,
    );
    const section = screen.getByRole('region', { name: 'Sign-in service' });
    expect(within(section).getByRole('term')).toHaveTextContent('Client ID');
    expect(within(section).getByRole('definition')).toHaveTextContent('unlisted');
    expect(screen.getByRole('group')).not.toHaveAttribute('open');
  });
});

describe('[ui-parts] the table', () => {
  it('stays a table on a phone, where each value says which column it is from', () => {
    render(
      <DataTable
        name="Background work"
        columns={['What', 'Last time', 'How it went']}
        rows={[
          { key: 'a', cells: ['Looking for replies', 'today, 8:12 am', 'Well'] },
          { key: 'b', cells: ['Copies', 'yesterday', 'Failed'], look: true },
        ]}
      />,
    );
    const table = screen.getByRole('table', { name: 'Background work' });
    expect(table).toHaveAttribute('role', 'table');
    expect(within(table).getAllByRole('columnheader')).toHaveLength(3);
    const row = within(table).getByRole('row', { name: /Needs a look.*Copies/ });
    expect(within(row).getByRole('rowheader')).toHaveTextContent('Copies');
    const cells = within(row).getAllByRole('cell');
    expect(cells.map((cell) => cell.dataset['column'])).toEqual(['Last time', 'How it went']);
  });
});

describe('[ui-parts] status labels', () => {
  it('say it in words, with a sign, and never by colour alone', () => {
    const { container } = render(
      <StatusLabel
        status={{
          kind: 'mapped',
          bucket: 'they_say_resolved',
          label: 'They say deleted',
          note: 'They wrote it today.',
        }}
      />,
    );
    expect(container).toHaveTextContent('They say deletedThey wrote it today.');
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('say something that makes sense for a state that nobody has placed yet', () => {
    render(<StatusLabel status={{ kind: 'unmapped', upstreamState: 'made-up-state' }} />);
    expect(screen.getByText(texts.unknownStatus)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('made-up-state');
  });
});

describe('[ui-parts] notes, warnings, and nothing to show', () => {
  it('are told without interrupting, unless they are a warning', () => {
    render(
      <>
        <Note>Only an admin can change this.</Note>
        <Note kind="stopped" title="You stopped the letters">
          Nothing goes.
        </Note>
        <Note kind="warning" title="These addresses do not work here">
          Use another one.
        </Note>
      </>,
    );
    expect(screen.getByText('Only an admin can change this.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('You stopped the letters');
    expect(screen.getByRole('alert')).toHaveTextContent('These addresses do not work here');
  });

  it('have a place for short messages before there is one, so that it is read out', () => {
    const { rerender } = render(<Said />);
    const place = screen.getByRole('status');
    expect(place).toBeEmptyDOMElement();
    rerender(<Said>Saved.</Said>);
    expect(place).toHaveTextContent('Saved.');
  });

  it('take a short message away after five seconds, and count anew for the next one', () => {
    vi.useFakeTimers();
    const Page = () => {
      const [said, say] = useSaid();
      return (
        <>
          <Said>{said}</Said>
          <Button
            onClick={() => {
              say('Saved.');
            }}
          >
            Save
          </Button>
        </>
      );
    };
    render(<Page />);
    const wait = (ms: number) => {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    };
    const save = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    };
    save();
    wait(4000);
    save();
    wait(4000);
    expect(screen.getByRole('status')).toHaveTextContent('Saved.');
    wait(1000);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    vi.useRealTimers();
  });

  it('say what is loading, and what to do when there is nothing', () => {
    render(
      <>
        <Loading what="the settings" />
        <Empty title="No messages yet" action={<Button onClick={vi.fn()}>Add a way</Button>}>
          They come when something waits for you.
        </Empty>
      </>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Loading the settings');
    expect(screen.getByText('No messages yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a way' })).toBeInTheDocument();
  });
});

describe('[ui-parts] the sentences of the parts', () => {
  const all = Object.values(texts).map((text) => (typeof text === 'string' ? text : text('X')));

  it('say "company", and never that something is deleted', () => {
    expect(all.length).toBeGreaterThan(20);
    for (const text of all) expect(text).not.toMatch(/broker|deleted|upstream/i);
  });

  it('stand in texts.ts and nowhere else', () => {
    const files = import.meta.glob<string>(['./*.tsx', '!./*.test.tsx'], {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    expect(Object.keys(files).length).toBeGreaterThan(10);
    for (const [name, code] of Object.entries(files)) {
      // Words between two tags, or in one of the attributes that people see or hear.
      expect(code.match(/>\s*[A-Z][a-z]+[^<>{}();=]*<\//g), name).toBeNull();
      expect(code.match(/\b(aria-label|placeholder|title|alt)="[^"]*"/g), name).toBeNull();
    }
  });
});

describe('[ui-parts] what a stranger can make long', () => {
  // The tests have no layout, so this only guards the rule. It was tried out in a browser.
  it('breaks in the small words of an event, such as a mail address', () => {
    expect(timeline).toMatch(/\.ui-event small \{[^}]*overflow-wrap: anywhere;/);
  });

  it('breaks in a note, such as a setting with an address in it', () => {
    expect(parts).toMatch(/\.ui-note \{[^}]*overflow-wrap: anywhere;/);
  });
});

describe('[ui-parts] the way back to where a page belongs', () => {
  it('is hidden on a phone only beside a list, where the frame shows one', () => {
    const phone = /@media \(max-width: 700px\) \{\n(.*?)\n\}/s.exec(parts)?.[1];
    if (phone === undefined) throw new Error('Expected styles for a phone');
    const up = <PageTitle up={{ href: '/list', label: 'Everybody' }}>Alex Example</PageTitle>;
    const { container } = render(
      <>
        <style>{phone}</style>
        <div className="ui-list">{up}</div>
        <div className="ui-pane">{up}</div>
      </>,
    );
    const shown = [...container.querySelectorAll('.ui-up')].map(
      (each) => getComputedStyle(each).display,
    );
    expect(shown).toEqual(['block', 'none']);
  });
});

describe('[ui-parts] what a page is about', () => {
  it('stands out as a heading of its own, larger than the text and than every other heading', () => {
    const { container } = render(
      <>
        <style>{base}</style>
        <style>{parts}</style>
        <PageTitle>Alex Example</PageTitle>
        <Topic icon="stopped" title="The folder is empty">
          <p>Is there a backup?</p>
        </Topic>
        <Section title="The last step">Go on</Section>
      </>,
    );
    const topic = screen.getByRole('heading', { level: 2, name: 'The folder is empty' });
    expect(screen.getByRole('region', { name: 'The folder is empty' })).toContainElement(topic);
    const size = (name: string) =>
      parseFloat(getComputedStyle(container.querySelector(name) ?? container).fontSize);
    expect(size('.ui-topic h2')).toBeGreaterThanOrEqual(1.25);
    expect(size('.ui-title h1')).toBeGreaterThan(size('.ui-topic h2'));
    expect(parts).toMatch(/\.ui-section > :is\(h2, h3\) \{[^}]*font-size: var\(--text-section\);/);
    expect(base).toMatch(/--text-section: 1\.0\d+rem;/);
  });
});
