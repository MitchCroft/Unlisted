import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUDIT_ACTIONS, type AuditAction, type ShownEntry, type TrailLine } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, NOW, ZOE, day } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const AT = `/people/${ZOE}/who-did-what`;
const OWN = '/account/sign-ins';
const YOU = { is: 'you' } as const;
const approved = (letters: number, at = NOW): TrailLine => ({
  ...{ at, by: YOU },
  what: { action: 'batch-approved', details: { letters } },
});
const items = () =>
  within(screen.getByRole('main'))
    .getAllByRole('listitem')
    .map(({ textContent }) => textContent);
const heading = () => screen.getByRole('heading', { level: 1 });
const days = () =>
  screen.getAllByRole('heading', { level: 2 }).map(({ textContent }) => textContent);

/** Zoe with this trail, for the account that owns her. */
function withTrail(...trail: readonly TrailLine[]): PretendServer {
  const pretend = new PretendServer();
  pretend.world.of(ZOE).trail = trail;
  return pretend;
}
const OLDER = 'Show older';

describe('[audit-trail] who did what for a person', () => {
  it('is one press away from the overview, the newest first, day by day', async () => {
    const max = { is: 'somebody', name: 'Max Example' } as const;
    const pretend = withTrail(
      approved(12),
      { at: day(30), by: max, what: { action: 'mailbox-changed', details: {} } },
      { at: day(20), by: YOU, what: { action: 'sharing-granted', details: { account: max } } },
    );
    await openApp(`/people/${ZOE}`, pretend);
    fireEvent.click(screen.getByRole('link', { name: 'Who did what' }));
    await settled();
    expect(heading()).toHaveTextContent('Who did what');
    expect(days()).toEqual(['Today', 'Yesterday', '20 December']);
    expect(items()).toEqual([
      expect.stringContaining('You approved 12 letters.'),
      expect.stringContaining('Max Example changed how the mailbox is connected.'),
      expect.stringContaining('You gave Max Example access.'),
    ]);
  });

  it('is not there for somebody who helps', async () => {
    const pretend = new PretendServer();
    const { asked, unmount } = await openApp(`/people/${BEN}`, pretend);
    expect(screen.queryByRole('link', { name: 'Who did what' })).toBeNull();
    unmount();
    await openApp(`/people/${BEN}/who-did-what`, pretend);
    expect(document.body).toHaveTextContent('Only whoever added this person sees who did what.');
    expect(asked.filter(({ url }) => url.includes('trail'))).toEqual([]);
  });

  it('shows 50 and adds the older ones, each once, and the focus goes to the first of them', async () => {
    const trail = [...Array(120).keys()].map((each) => approved(120 - each));
    const pretend = withTrail(...trail);
    await openApp(AT, pretend);
    expect(items()).toHaveLength(50);
    // Somebody does more in the meantime.
    pretend.world.of(ZOE).trail = [approved(121), ...trail];
    fireEvent.click(screen.getByRole('button', { name: OLDER }));
    await settled();
    expect(items()).toHaveLength(100);
    expect(document.activeElement).toHaveTextContent('You approved 70 letters.');
    fireEvent.click(screen.getByRole('button', { name: OLDER }));
    await settled();
    expect(screen.queryByRole('button', { name: OLDER })).toBeNull();
    const shown = items().map((text) => Number(/approved (\d+)/.exec(text)?.[1]));
    expect(shown).toEqual([...Array(120).keys()].map((each) => 120 - each));
    expect(days()).toEqual(['Today']);
  });

  it('keeps what it shows when the older ones do not come, and can begin again', async () => {
    const pretend = withTrail(...[...Array(60).keys()].map((each) => approved(60 - each)));
    await openApp(AT, pretend);
    pretend.behave({ kind: 'answers', status: 404, body: {} }, 'personTrail');
    fireEvent.click(screen.getByRole('button', { name: OLDER }));
    await settled();
    expect(screen.getByRole('alert')).toHaveTextContent('Unlisted could not load older entries');
    expect(items()).toHaveLength(50);
    pretend.behave({ kind: 'works' }, 'personTrail');
    fireEvent.click(screen.getByRole('button', { name: 'Start from the newest' }));
    await settled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(items()).toHaveLength(50);
    fireEvent.click(screen.getByRole('button', { name: OLDER }));
    await settled();
    expect(items()).toHaveLength(60);
  });

  it('has a general line for one that cannot be read, in its place', async () => {
    await openApp(AT, withTrail(approved(2), { at: NOW }, approved(1), {}));
    expect(items()).toEqual([
      expect.stringContaining('You approved 2 letters.'),
      expect.stringContaining('Something was done that this version of Unlisted cannot show.'),
      expect.stringContaining('You approved 1 letter.'),
      expect.stringContaining('Something was done that this version of Unlisted cannot show.'),
    ]);
    expect(days()).toEqual(['Today', 'On a day that cannot be read']);
  });

  it('shows an action of a newer server in the same way', async () => {
    const what = { action: 'later', details: {} } as unknown as ShownEntry;
    await openApp(AT, withTrail({ at: NOW, by: YOU, what }, approved(1)));
    expect(items()).toEqual([
      expect.stringContaining('Something was done that this version of Unlisted cannot show.'),
      expect.stringContaining('You approved 1 letter.'),
    ]);
  });

  it('says how far back it goes, and that it proves nothing', async () => {
    const pretend = withTrail(approved(1));
    const { unmount } = await openApp(AT, pretend);
    expect(document.body).toHaveTextContent(
      'Unlisted removes no entries at the moment. Older ones may be gone, if there was a limit before.',
    );
    expect(document.body).not.toHaveTextContent('for good');
    expect(document.body).toHaveTextContent('Whoever runs Unlisted could change them');
    unmount();
    pretend.world.auditKeptForDays = 90;
    await openApp(AT, pretend);
    expect(document.body).toHaveTextContent(
      'Entries go some time after 90 days. Some may have gone earlier, if the limit was shorter before.',
    );
  });

  it('says that there are no entries, and not that there never were any, and what went wrong', async () => {
    const pretend = withTrail();
    const { unmount } = await openApp(AT, pretend);
    expect(document.body).toHaveTextContent('No entries');
    expect(document.body).not.toHaveTextContent('Nothing yet');
    unmount();
    pretend.behave({ kind: 'no-connection' }, 'personTrail');
    await openApp(AT, pretend);
    expect(screen.getByRole('alert')).toHaveTextContent('could not load');
  });
});

describe('[audit-trail] the sentence for each action', () => {
  const SAMPLES = {
    ...{ count: 3, 'yes-or-no': true, 'app-id': YOU, 'request-ref': {} },
    'link-id': {},
  };
  /** Every action, with each of the words that its details can be. */
  const everyWord = (Object.keys(AUDIT_ACTIONS) as AuditAction[]).flatMap((action) => {
    const forms = Object.entries<keyof typeof SAMPLES | readonly string[]>(AUDIT_ACTIONS[action]);
    const words = forms.flatMap(([name, form]) =>
      typeof form === 'string' ? [] : form.map((word) => [name, word] as const),
    );
    return (words.length === 0 ? [undefined] : words).map((said) => {
      const details = Object.fromEntries(
        forms.map(([name, form]) => [
          name,
          name === said?.[0] ? said[1] : typeof form === 'string' ? SAMPLES[form] : form[0],
        ]),
      );
      return { name: [action, ...(said ?? [])].join(' '), what: { action, details } as ShownEntry };
    });
  });
  /** With two details that are words, the first words of both are one and the same entry. */
  const all = [...new Map(everyWord.map((each) => [JSON.stringify(each.what), each])).values()];
  /** One page has 50. */
  const pages = Array.from({ length: Math.ceil(all.length / 50) }, (_, page) =>
    all.slice(page * 50, (page + 1) * 50),
  );

  it('is there for all, in plain words, whoever did it', async () => {
    for (const by of [
      undefined,
      YOU,
      { is: 'somebody', name: 'Max Example' },
      { is: 'somebody' },
      { is: 'deleted' },
    ] as const) {
      const pretend = withTrail();
      for (const some of pages) {
        pretend.world.of(ZOE).trail = some.map(({ what }) => ({ at: NOW, by, what }));
        const { unmount } = await openApp(AT, pretend);
        const texts = items();
        expect(texts).toHaveLength(some.length);
        for (const [at, text] of texts.entries()) {
          expect(text, some[at]?.name).not.toMatch(/broker|deleted|upstream/i);
          expect(text, some[at]?.name).toMatch(/^.*[ap]m (Refused )?[A-Z][^<>]*\.$/);
          expect(text, some[at]?.name).not.toMatch(
            /undefined|null|\[object|cannot show|[a-z]-[a-z]+-|\byou (is|was|has)\b/,
          );
        }
        unmount();
      }
    }
  });

  it('is another one for each word of its details', async () => {
    const pretend = withTrail();
    const texts: (string | null)[] = [];
    for (const some of pages) {
      pretend.world.of(ZOE).trail = some.map(({ what }) => ({ at: NOW, by: YOU, what }));
      const { unmount } = await openApp(AT, pretend);
      texts.push(...items());
      unmount();
    }
    expect(texts).toHaveLength(all.length);
    expect(new Set(texts).size).toBe(all.length);
  });

  it('says for how long the texts of replies are kept, and how many were older', async () => {
    const chosen = (days: number, older: number): TrailLine => ({
      ...{ at: NOW, by: YOU },
      what: {
        action: 'reply-texts-time-chosen',
        details: { keep: days === 0 ? 'until-deleted' : 'for-days', days, texts: older },
      },
    });
    await openApp(AT, withTrail(chosen(365, 0), chosen(30, 1), chosen(45, 1200), chosen(0, 0)));
    expect(items()).toEqual([
      expect.stringMatching(/You chose to keep the texts of replies for 12 months\.$/),
      expect.stringMatching(/for 30 days\. 1 text was older than that\.$/),
      expect.stringMatching(/for 45 days\. 1,200 texts were older than that\.$/),
      expect.stringMatching(/You chose to keep the texts of replies without a limit\.$/),
    ]);
  });

  it('[reply-classes] says what somebody said that an answer means, and what it was before', async () => {
    const said = (
      before: 'nobody-said' | 'deleted',
      now: 'deleted' | 'not-sure',
      company?: string,
    ): TrailLine => ({
      ...{ at: NOW, by: YOU },
      what: {
        action: 'answer-meaning-said',
        details: { request: company === undefined ? {} : { company }, before, now },
      },
    });
    await openApp(
      AT,
      withTrail(said('nobody-said', 'deleted', 'Made-up Data'), said('deleted', 'not-sure')),
    );
    expect(items()).toEqual([
      expect.stringMatching(
        /You said what an answer of Made-up Data means: they say they have removed it\.$/,
      ),
      expect.stringMatching(
        /You said what an answer means: not sure\. Before, it was: they say they have removed it\.$/,
      ),
    ]);
  });

  it('never has a name for a company or an account that is gone', async () => {
    await openApp(
      AT,
      withTrail(
        { at: NOW, by: YOU, what: { action: 'letter-skipped', details: { request: {} } } },
        {
          ...{ at: NOW, by: { is: 'deleted' as const } },
          what: { action: 'letter-skipped', details: { request: { company: 'Made-up Data' } } },
        },
        {
          ...{ at: NOW, by: YOU },
          what: { action: 'sharing-revoked', details: { account: { is: 'deleted' } } },
        },
      ),
    );
    expect(items()).toEqual([
      expect.stringContaining('You set a letter aside.'),
      expect.stringContaining('Somebody whose account is gone set a letter to Made-up Data aside.'),
      expect.stringContaining('You took the access away from somebody whose account is gone.'),
    ]);
  });
});

describe('[audit-trail] your sign-ins', () => {
  const refused = (
    times: number,
    minutes: number,
    at = NOW,
    why: 'wrong-password' | 'wrong-old-password' = 'wrong-password',
  ): TrailLine => ({
    at,
    what: {
      action: 'login-refused-to-account',
      details: { account: YOU, why, times, minutes },
    },
  });
  const signedIn = (at: string): TrailLine => ({
    ...{ at, by: YOU },
    what: { action: 'login-with-password', details: {} },
  });
  const minutesAgo = (many: number) => new Date(Date.parse(NOW) - many * 60_000).toISOString();

  it('are one press away from your account, with the refused ones marked', async () => {
    const pretend = new PretendServer();
    pretend.world.ownTrail = [
      refused(7, 5),
      refused(1, 1),
      signedIn(day(30)),
      { at: day(30), by: YOU, what: { action: 'login-with-service', details: {} } },
      { at: day(30), by: YOU, what: { action: 'login', details: {} } },
      {
        ...{ at: day(20), by: { is: 'somebody' as const } },
        what: { action: 'admin-right-given', details: { account: YOU } },
      },
    ];
    await openApp('/account', pretend);
    fireEvent.click(screen.getByRole('link', { name: 'See your sign-ins' }));
    await settled();
    expect(heading()).toHaveTextContent('Your sign-ins');
    expect(items()).toEqual([
      expect.stringMatching(
        /Refused.*Signing in to your account was refused 7 times in the 5 minutes after this time: the password was wrong\./,
      ),
      expect.stringMatching(/Refused.*Signing in to your account was refused: the password was/),
      expect.stringMatching(/Somebody signed in to your account with its password\./),
      expect.stringMatching(/Somebody signed in to your account through the sign-in service\./),
      expect.stringMatching(/Somebody signed in to your account\./),
      expect.stringMatching(/An admin made your account an admin\./),
    ]);
    expect(document.body).toHaveTextContent('can take an hour to show up here');
  });

  it('[audit-channels] say when messages began to go somewhere else, and when that changed', async () => {
    const pretend = new PretendServer();
    const did = (what: ShownEntry): TrailLine => ({ at: NOW, by: YOU, what });
    pretend.world.ownTrail = [
      did({ action: 'channel-removed', details: {} }),
      did({ action: 'channel-switched', details: { on: false } }),
      did({ action: 'channel-switched', details: { on: true } }),
      did({ action: 'channel-changed', details: {} }),
      did({ action: 'channel-added', details: {} }),
    ];
    await openApp(OWN, pretend);
    expect(items().map((line) => line.replace(/^.*?(?=You )/, ''))).toEqual([
      'You removed a place outside Unlisted where messages went.',
      'You switched off the messages to a place outside Unlisted.',
      'You switched on the messages to a place outside Unlisted.',
      'You changed a place outside Unlisted where messages go.',
      'You added a place outside Unlisted where messages go.',
    ]);
  });

  it('have a typing mistake before the sign-in that came after it, also over two pages', async () => {
    const pretend = new PretendServer();
    // As the server gives them: by when they were written down, which was an hour after the first try.
    pretend.world.ownTrail = [
      refused(1, 60, minutesAgo(61)),
      signedIn(minutesAgo(60)),
      ...Array.from({ length: 47 }, () => signedIn(minutesAgo(100))),
      refused(2, 60, minutesAgo(200)),
      signedIn(minutesAgo(170)),
      signedIn(minutesAgo(180)),
      signedIn(minutesAgo(300)),
    ];
    await openApp(OWN, pretend);
    expect(items()[0]).toMatch(/signed in/);
    expect(items()[1]).toMatch(/Refused/);
    fireEvent.click(screen.getByRole('button', { name: OLDER }));
    await settled();
    expect(items()).toHaveLength(53);
    expect(items().slice(-4)).toEqual([
      expect.stringMatching(/signed in/),
      expect.stringMatching(/signed in/),
      expect.stringMatching(/refused 2 times in the 60 minutes after this time/),
      expect.stringMatching(/signed in/),
    ]);
    expect(document.activeElement).toBe(screen.getAllByRole('listitem').at(-4));
  });

  it('say only what the app knows', async () => {
    const pretend = new PretendServer();
    pretend.world.ownTrail = [signedIn(NOW), refused(1, 60, minutesAgo(5), 'wrong-old-password')];
    await openApp(OWN, pretend);
    expect(items()[1]).toMatch(
      /Somebody typed a wrong old password under “Change your password”\.$/,
    );
    expect(document.body).not.toHaveTextContent('You signed in');
    expect(document.body).not.toHaveTextContent('Signing in to your account was refused');
    for (const said of [
      '“You” is whoever was signed in to your account.',
      'If something here was not you, change your password and tell whoever runs Unlisted.',
      'Tries that had to wait, because there were too many, are never here.',
    ]) {
      expect(document.body).toHaveTextContent(said);
    }
  });

  it('are asked for only about whoever is signed in', async () => {
    const { asked } = await openApp(OWN);
    const urls = asked.filter(({ url }) => url.includes('trail')).map(({ url }) => url);
    expect(urls).toEqual(['/api/account/trail']);
  });
});

describe('[audit-trail] refused sign-ins for an admin', () => {
  it('are a number, without at whose account', async () => {
    const pretend = new PretendServer();
    pretend.world.refusedSignIns = { lastWeek: 304, all: 1325, damaged: 1 };
    await openApp('/admin/sign-in', pretend);
    expect(document.body).toHaveTextContent('Refused sign-ins');
    expect(document.body).toHaveTextContent('304 times in the last 7 days');
    expect(document.body).toHaveTextContent('1,325 times in all');
    expect(document.body).toHaveTextContent('There were more: 1 entry about it cannot be read.');
    expect(document.body).toHaveTextContent('does not say at whose account');
    expect(document.body).not.toHaveTextContent('Everybody sees');
    expect(document.body).toHaveTextContent(
      'Tries that had to wait, because there were too many, and those with an address that no account has are only in this number.',
    );
    expect(document.body).toHaveTextContent('Unlisted removes no entries at the moment.');
  });

  it('are never said to be none while one of them cannot be read', async () => {
    const pretend = new PretendServer();
    const { unmount } = await openApp('/admin/sign-in', pretend);
    expect(document.body).toHaveTextContent('Signing in was never refused');
    unmount();
    pretend.world.refusedSignIns = { lastWeek: 0, all: 0, damaged: 2 };
    await openApp('/admin/sign-in', pretend);
    expect(document.body).not.toHaveTextContent('never refused');
    expect(document.body).toHaveTextContent('There were more: 2 entries about it cannot be read.');
  });

  it('do not keep the settings from being shown when they fail', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'no-connection' }, 'refusedSignIns');
    await openApp('/admin/sign-in', pretend);
    expect(heading()).toHaveTextContent('Signing in');
    expect(screen.getByRole('alert')).toHaveTextContent('how often signing in was refused');
  });
});
