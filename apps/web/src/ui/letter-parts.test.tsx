import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Columns } from './frame.js';
import { MailLink, Progress, TitleWithSteps, ToCopy } from './letter-parts.js';
import { PageTitle } from './page-title.js';
import { LetterSheetOf } from './rows.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const mail = (to: string, subject: string, text = 'Text') => {
  render(
    <MailLink to={to} subject={subject} text={text}>
      Open
    </MailLink>,
  );
  return screen.queryByRole('link', { name: 'Open' })?.getAttribute('href') ?? undefined;
};
/** What a mail program reads in the address. */
const read = (href = '') => {
  const [to = '', fields = ''] = href.replace('mailto:', '').split('?');
  return {
    to: decodeURIComponent(to),
    fields: fields.split('&').map((field) => field.split('=').map(decodeURIComponent)),
  };
};

describe('[manual-send] the link to the mail program', () => {
  it.each([
    'Request & more? #1 = 100% + "you" <x>',
    'A&bcc=other@example.org',
    'A?cc=other@example.org&body=Other',
    'Löschung – ü 日本 😀',
  ])('keeps every sign of a subject in the subject: %s', (subject) => {
    const { to, fields } = read(mail('a+b@example.org', subject));
    expect(to).toBe('a+b@example.org');
    expect(fields).toEqual([
      ['subject', subject],
      ['body', 'Text'],
    ]);
  });

  it('begins no other field with a new line in a subject', () => {
    const { fields } = read(mail('a@example.org', 'One\r\nBcc: other@example.org'));
    expect(fields[0]).toEqual(['subject', 'One Bcc: other@example.org']);
  });

  it('has the lines of the letter as a mail has them, and stands half a sign', () => {
    const { fields } = read(mail('a@example.org', 'A\uD800', 'One\nTwo\r\nThree'));
    expect(fields).toEqual([
      ['subject', 'A\uFFFD'],
      ['body', 'One\r\nTwo\r\nThree'],
    ]);
  });

  it.each([
    'a@example.org,b@example.org',
    'a@example.org?cc=b@example.org',
    'nobody',
    'a b@example.org',
    '',
  ])('is not there, or keeps to one address, for %s', (to) => {
    const href = mail(to, 'A');
    if (href === undefined) return;
    expect(href.split('?')).toHaveLength(2);
    expect(read(href).to).toBe(to);
    expect(read(href).fields.map(([name]) => name)).toEqual(['subject', 'body']);
  });
});

describe('[ui-parts] what stands around a letter', () => {
  it('says that a piece is copied, and selects it where the browser cannot copy', async () => {
    vi.stubGlobal('navigator', { clipboard: undefined });
    render(<ToCopy pieces={[{ name: 'Address', text: 'a@example.org' }]} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy Address' }));
      await Promise.resolve();
    });
    expect(window.getSelection()?.toString()).toBe('a@example.org');
    expect(screen.queryByText('Copied')).toBeNull();
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy Address' }));
      await Promise.resolve();
    });
    expect(screen.getByText('Copied')).toBeInTheDocument();
  });

  it('goes round at both ends, and has no steps for one alone', () => {
    const onStep = vi.fn();
    const { rerender } = render(
      <TitleWithSteps at={0} count={3} onStep={onStep}>
        <PageTitle>A letter</PageTitle>
      </TitleWithSteps>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Letter before' }));
    expect(onStep).toHaveBeenLastCalledWith(2);
    rerender(
      <TitleWithSteps at={0} count={1} onStep={onStep}>
        <PageTitle>A letter</PageTitle>
      </TitleWithSteps>,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('tells how far something is', () => {
    render(<Progress label="Gone" done={3} of={12} />);
    const bar = screen.getByRole('progressbar', { name: 'Gone' });
    expect(bar).toHaveAttribute('aria-valuemax', '12');
    expect(bar).toHaveAttribute('aria-valuenow', '3');
  });

  it('marks whole words only, and the longest first', () => {
    render(
      <LetterSheetOf
        facts={[]}
        text="I am Ann Lee. Ann, Annex and (a.b)."
        marked={['Ann', 'Ann Lee', '(a.b)']}
      />,
    );
    const marks = within(screen.getByRole('article'))
      .getAllByText(/./, { selector: 'mark' })
      .map((mark) => mark.textContent);
    expect(marks).toEqual(['Ann Lee', 'Ann', '(a.b)']);
  });

  it('keeps what is below a list outside of what is scrolled', () => {
    render(<Columns list={<p>Long</p>} foot={<button type="button">Send</button>} />);
    expect(screen.getByText('Long').closest('.ui-list')).not.toContainElement(
      screen.getByRole('button', { name: 'Send' }),
    );
  });
});
