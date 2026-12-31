import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { giveRequests } from '../server/pretend/many-requests.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NOW, ZOE } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

const AT = `/people/${ZOE}/companies`;

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const heading = (name: string | RegExp, level = 1) =>
  screen.queryByRole('heading', { name, level });
const group = (name: RegExp) => screen.getByRole('region', { name });
const rowsIn = (name: RegExp) =>
  within(group(name))
    .getAllByRole('link')
    .map((link) => link.textContent.replace(/\s+/g, ' ').trim());
const find = (text: string) =>
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a company' }), {
    target: { value: text },
  });
const many = (count: number) => {
  const pretend = new PretendServer();
  giveRequests(pretend.world.of(ZOE), count);
  return pretend;
};

describe('[dashboard] the list of companies', () => {
  it('has a part for each group, in the order of what matters most', async () => {
    await openApp(AT);
    expect(heading('13 companies')).toHaveFocus();
    const names = screen
      .getAllByRole('region')
      .map((part) => part.textContent)
      .filter((text) => !text.startsWith('Back'));
    expect(names).toEqual([
      expect.stringMatching(/^Needs you.*5/),
      expect.stringMatching(/^You can complain.*2/),
      expect.stringMatching(/^Waiting for them.*2/),
      expect.stringMatching(/^They say resolved.*2/),
      expect.stringMatching(/^Closed.*1/),
      expect.stringMatching(/^State not known.*1/),
    ]);
  });

  it.each([
    [/^Needs you/, ['Example People Search Draft ready', 'Test Address Book Reply to read']],
    [/^You can complain/, ['Specimen Contacts', 'Placeholder Records']],
    [/^Waiting for them/, ['Reminded Example', 'Quiet Example Lists']],
    [/^They say resolved/, ['Imaginary Background Checks', 'Empty Example Records']],
    [/^Closed/, ['Example Phone Pages']],
    [/^State not known/, ['Unknown Example']],
  ])('shows what is in %s', async (name, rows) => {
    await openApp(AT);
    for (const row of rows) {
      expect(rowsIn(name)).toContainEqual(expect.stringContaining(row));
    }
  });

  it('tells when the next thing is due, the soonest first', async () => {
    await openApp(AT);
    const dates = within(group(/^Waiting for them/))
      .getAllByRole('heading', { level: 3 })
      .map(({ textContent }) => textContent);
    expect(dates).toEqual(['You can complain from 6 January 1', 'Reminder on 9 January 1']);
  });

  it('finds a company while somebody types, whatever the case', async () => {
    await openApp(AT);
    find('  TEST addr');
    expect(screen.getAllByRole('region', { name: /Needs you|Waiting|resolved/ })).toHaveLength(1);
    expect(rowsIn(/^Needs you/)).toEqual([expect.stringContaining('Test Address Book')]);
    expect(screen.getByRole('status')).toHaveTextContent('1 company found');
    find('nobody');
    expect(document.body).toHaveTextContent('No company here has that name.');
    fireEvent.click(screen.getByRole('button', { name: 'Show all companies' }));
    expect(heading('13 companies')).toBeInTheDocument();
    expect(rowsIn(/^Needs you/)).toHaveLength(5);
    expect(within(group(/^Needs you/)).getAllByRole('link')[0]).toHaveFocus();
  });

  it('keeps what is open in sight in a list that is cut, and goes on after "Show all"', async () => {
    const open = 'req-00000199';
    await openApp(`${AT}/waiting/${open}`, many(200));
    const row = screen.getByRole('link', { current: true });
    expect(row).toHaveTextContent('Junipermoor');
    const part = row.closest<HTMLElement>('.ui-row-part');
    if (part === null) throw new Error('No such part');
    const links = () => within(part).getAllByRole('link');
    expect(links()).toHaveLength(7);
    fireEvent.click(within(part).getByRole('button', { name: /^Show all/ }));
    expect(links().length).toBeGreaterThan(12);
    expect(links()[6]).toHaveFocus();
    expect(links()[6]).not.toBe(row);
  });

  it('goes on at the first new one also where the open one is in between', async () => {
    const pretend = many(200);
    const of = pretend.world.of(ZOE);
    of.requests = of.requests
      .filter(({ status }) => status.kind === 'mapped' && status.label === 'Sent and waiting')
      .slice(0, 40);
    of.requests = of.requests.map((one) => ({ ...one, next: undefined }));
    const names = [...of.requests].sort((a, b) => a.company.localeCompare(b.company));
    await openApp(`${AT}/waiting/${names[6]?.ref ?? ''}`, pretend);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 40' }));
    expect(within(group(/^Waiting/)).getAllByRole('link')[7]).toHaveFocus();
  });

  it('is quick with 900: one question to the server, and only some rows at first', async () => {
    const { asked } = await openApp(AT, many(900));
    expect(heading('900 companies')).toBeInTheDocument();
    expect(document.querySelectorAll('.ui-list a').length).toBeLessThan(200);
    const listed = () =>
      asked.filter(({ url }) => url.includes('/requests?') || url.endsWith('/requests')).length;
    expect(listed()).toBe(1);
    find('amber');
    await settled();
    expect(screen.getByText(/companies found$/)).toHaveTextContent('90 companies found');
    expect(listed()).toBe(1);
    const more = screen.getAllByRole('button', { name: /^Show all \d+/ });
    const [first] = more;
    const before = document.querySelectorAll('.ui-list a').length;
    if (first !== undefined) fireEvent.click(first);
    expect(document.querySelectorAll('.ui-list a').length).toBeGreaterThan(before);
  });

  it('opens a company beside the list, which stays as it is', async () => {
    const { asked } = await openApp(AT);
    find('example');
    fireEvent.click(screen.getByRole('link', { name: /Quiet Example Lists/ }));
    await settled();
    expect(heading('Quiet Example Lists', 2)).toHaveFocus();
    expect(window.location.pathname).toBe(`${AT}/req-00000010`);
    expect(screen.getByRole('searchbox')).toHaveValue('example');
    expect(asked.filter(({ url }) => url.endsWith('/requests'))).toHaveLength(1);
    expect(screen.getByRole('link', { current: true })).toHaveTextContent('Quiet Example Lists');
  });

  it('says that nothing is there yet', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).requests = [];
    await openApp(AT, pretend);
    expect(heading('No companies yet')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('shows what went wrong, and says that some requests cannot be read', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'no-connection' }, 'requests');
    pretend.world.of(ZOE).work = { damaged: 1 };
    await openApp(AT, pretend);
    expect(heading('Companies')).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('could not load the companies');
    pretend.behave({ kind: 'works' }, 'requests');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settled();
    expect(document.body).toHaveTextContent('1 request cannot be read');
  });
});

describe('[dashboard] one group of companies', () => {
  it.each([
    ['needs-you', 'Needs you', 5],
    ['can-complain', 'You can complain', 2],
    ['waiting', 'Waiting for them', 2],
    ['they-say-resolved', 'They say resolved', 2],
    ['closed', 'Closed', 1],
    ['not-known', 'State not known', 1],
  ])('has a page of its own: %s', async (address, name, count) => {
    await openApp(`${AT}/${address}`);
    expect(heading(name)).toHaveFocus();
    const parts = screen.getAllByRole('region', { name: new RegExp(`^${name}`) });
    expect(parts).toHaveLength(1);
    expect(screen.getAllByRole('region')).toHaveLength(2);
    expect(rowsIn(new RegExp(`^${name}`))).toHaveLength(count);
    const [menu] = screen.getAllByRole('link', { current: 'page' });
    expect(menu).toHaveTextContent(new RegExp(`${name} ${String(count)}`));
  });

  it('stays on the page while one of its companies is open', async () => {
    await openApp(`${AT}/waiting`);
    fireEvent.click(screen.getByRole('link', { name: /Quiet Example Lists/ }));
    await settled();
    expect(window.location.pathname).toBe(`${AT}/waiting/req-00000010`);
    expect(heading('Waiting for them')).toBeInTheDocument();
  });

  it('can be chosen above the list, for a phone, which has no such menu', async () => {
    setNarrow(true);
    await openApp(AT);
    const choice = screen.getByRole('combobox', { name: 'Show' });
    expect(within(choice).getAllByRole('option')[0]).toHaveTextContent('All 13');
    fireEvent.change(choice, { target: { value: 'closed' } });
    expect(heading('Closed')).toBeInTheDocument();
    expect(rowsIn(/^Closed/)).toHaveLength(1);
    fireEvent.click(screen.getByRole('link', { name: /Example Phone Pages/ }));
    await settled();
    expect(heading('Example Phone Pages')).toHaveFocus();
    fireEvent.click(screen.getByRole('link', { name: 'Back to Companies' }));
    await settled();
    expect(heading('Closed')).toBeInTheDocument();
  });
});

describe('[dashboard] the companies as lines in time', () => {
  const lines = () => {
    fireEvent.click(screen.getByRole('radio', { name: 'Timeline' }));
  };

  it('puts those together that go the same way, and opens them on a press', async () => {
    await openApp(AT, many(200));
    lines();
    const waiting = within(group(/^Waiting for them/));
    const [first] = waiting.getAllByRole('button', { name: /companies/, expanded: false });
    expect(first).toHaveTextContent(/\d+ companies.*You can complain from/);
    if (first !== undefined) fireEvent.click(first);
    expect(first).toHaveAttribute('aria-expanded', 'true');
    expect(waiting.getAllByRole('link').length).toBeGreaterThan(1);
  });

  const several = (name: RegExp) =>
    within(group(name))
      .getAllByRole('button', { name: /companies/ })
      .map(({ textContent }) => textContent);

  it('says when the letters went where lines would read the same', async () => {
    await openApp(AT, many(200));
    lines();
    const settled = several(/^They say resolved/);
    expect(settled.filter((text) => text.includes('They say deleted')).sort()).toEqual([
      expect.stringMatching(/^6 companies They say deleted, letters went 19 December/),
      expect.stringMatching(/^6 companies They say deleted, letters went 26 December/),
      expect.stringMatching(/^9 companies They say deleted, letters went 12 December/),
      expect.stringMatching(/^9 companies They say deleted, letters went 5 December/),
    ]);
    // These have a date of their own already.
    expect(several(/^Waiting for them/).join()).not.toContain('letters went');
  });

  it('says when the reminders went where the letters went on one day', async () => {
    const pretend = many(200);
    const of = pretend.world.of(ZOE);
    of.requests = of.requests
      .filter(({ toDo }) => toDo === 'complain')
      .slice(0, 6)
      .map((one, at) => ({ ...one, remindedAt: `2026-12-0${at < 3 ? '1' : '8'}T10:00:00.000Z` }));
    await openApp(AT, pretend);
    lines();
    expect(several(/^You can complain/).sort()).toEqual([
      expect.stringMatching(/^3 companies .*, letters went 22 October, reminders went 1 December/),
      expect.stringMatching(/^3 companies .*, letters went 22 October, reminders went 8 December/),
    ]);
  });

  it('goes on at the first new line after "Show all"', async () => {
    const pretend = many(200);
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.map((one, at) => ({
      ...one,
      status: { kind: 'mapped', bucket: 'closed', label: `Made-up state ${String(at)}` },
      next: undefined,
    }));
    await openApp(AT, pretend);
    lines();
    const links = () => within(group(/^Closed/)).getAllByRole('link');
    expect(links()).toHaveLength(30);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 200' }));
    expect(links()).toHaveLength(200);
    expect(links()[30]).toHaveFocus();
  });

  it('explains its signs, and says in words what a line shows', async () => {
    await openApp(AT);
    lines();
    const legend = screen.getByRole('list', { name: 'What the signs on the lines mean' });
    expect(
      within(legend)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Letter went',
      'They wrote',
      'Reminder went',
      'Reminder is due',
      'You can complain',
    ]);
    expect(rowsIn(/^Needs you/)).toContainEqual(
      expect.stringMatching(/People Search.*not sent yet/),
    );
    expect(rowsIn(/^Waiting/)).toContainEqual(
      expect.stringMatching(/Reminded Example.*You can complain from 6 January/),
    );
    for (const drawing of document.querySelectorAll('svg')) {
      expect(drawing).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('shows every company that was found', async () => {
    await openApp(AT, many(200));
    lines();
    find('amberfield');
    await settled();
    expect(document.querySelectorAll('.ui-list a[href*="/companies/req-"]')).toHaveLength(2);
  });
});
