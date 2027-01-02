import {
  LINK_RULES,
  Links,
  ProblemError,
  type Account,
  type AccountId,
  type Secret,
  type WaysToSignIn,
} from '@unlisted/core';
import { SERVICE, SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { runWayBack, type WayBackParts } from './command.js';

const BOTH: WaysToSignIn = { password: true, service: SERVICE };
const PASSWORD: WaysToSignIn = { password: true, service: undefined };

let app: SignInSetup;
let ways: WaysToSignIn;
/** What stands in the terminal, without the link. */
let written: string;
let links: string[];
/** What somebody types. Undefined when there is no terminal. */
let answers: (string | undefined)[] | undefined;
let asked: string[];
let open: string[];
let beforeMaking: () => Promise<unknown>;
beforeEach(() => {
  app = new SignInSetup();
  [ways, written, links, answers, asked, open] = [PASSWORD, '', [], undefined, [], []];
  beforeMaking = () => Promise.resolve();
});

const run = (typed: readonly string[] = [], more: Partial<WayBackParts> = {}): Promise<0 | 1> =>
  runWayBack({
    typed,
    readSettings: () => ({ waysToSignIn: ways }),
    isInLog: () => false,
    open: () => {
      open.push('open');
      const { tokens, ids, clock, timers, logger, linkRepository: repository } = app;
      const parts = { repository, tokens, ids, clock, timers, logger, ways };
      const service = new Links({ ...parts, baseUrl: 'https://unlisted.example.org' });
      return Promise.resolve({
        accounts: app.accountRepository,
        links: {
          make: async (wanted) => {
            await beforeMaking();
            return service.make(wanted);
          },
        },
        close: () => {
          open.pop();
          return Promise.resolve();
        },
      });
    },
    terminal: {
      canAsk: answers !== undefined,
      write: (text) => (written += `${text}\n\n`),
      ask: (question) => {
        // Nothing may wait for somebody who thinks.
        expect(open).toEqual([]);
        asked.push(question);
        return Promise.resolve(answers?.shift());
      },
      showLink: (link: Secret) => links.push(link.reveal()),
    },
    ...more,
  });

const admin = (name: string): Promise<AccountId> => app.addAccount(`${name}@example.org`, 'admin');
const change = (id: AccountId, more: Partial<Account>): void => {
  const account = app.data.accounts.get(id);
  if (account !== undefined) app.data.accounts.set(id, { ...account, ...more });
};
/** For whom links were made, as the audit trail says it. */
const madeFor = (): unknown[] =>
  app.data.entries.flatMap(({ action, accountId, details }) =>
    action === 'link-made-for-account' ? [{ by: accountId, ...details }] : [],
  );
const byCommand = (account: AccountId): object => ({
  ...{ by: undefined, account, purpose: 'new-password', how: 'by-command' },
  link: expect.any(String) as unknown,
});

describe('[way-back] the command for a new password', () => {
  it('makes a link at once for the only admin, and shows it only there', async () => {
    const ann = await admin('ann');
    await app.addAccount('ben@example.org');
    expect(await run()).toBe(0);
    expect(links).toEqual([
      expect.stringMatching(/^https:\/\/unlisted\.example\.org\/link#token-/),
    ]);
    expect(written).toMatch(/^A link for a new password of ann@example\.org:\n/);
    expect(written).toContain('for 1 hour');
    expect(LINK_RULES['new-password'].lastsMs.command).toBe(3_600_000);
    expect(written).not.toContain('ben@');
    expect(madeFor()).toEqual([byCommand(ann)]);
    const token = links[0]?.split('#')[1] ?? '';
    expect(JSON.stringify([...app.data.links, app.data.entries])).not.toContain(token);
    expect(app.logger.entries).toEqual([]);
    expect(open).toEqual([]);
  });

  it('asks which one when there are several, until the number is on the list', async () => {
    await admin('cas');
    const ann = await admin('ann');
    answers = ['ann', '0', '3', '1.0', ' 1 '];
    expect(await run()).toBe(0);
    expect(asked).toHaveLength(5);
    expect(written).toContain('  1  ann@example.org\n  2  cas@example.org\n');
    expect(madeFor()).toEqual([byCommand(ann)]);
  });

  it.each([[''], [undefined]])('makes none when somebody stops: %j', async (answer) => {
    await admin('ann');
    await admin('cas');
    answers = [answer];
    expect(await run()).toBe(1);
    expect(asked).toHaveLength(1);
    expect(written).toContain('No link was made.');
    expect(madeFor()).toEqual([]);
  });

  it('takes the one that is named, however the address is written', async () => {
    await admin('ann');
    const cas = await admin('cas');
    expect(await run([' CAS@Example.org'])).toBe(0);
    expect(asked).toEqual([]);
    expect(madeFor()).toEqual([byCommand(cas)]);
  });

  it('says how to name one where nobody can be asked', async () => {
    await admin('ann');
    await admin('cas');
    expect(await run()).toBe(1);
    expect(asked).toEqual([]);
    expect(written).toContain('  ann@example.org\n  cas@example.org');
    expect(written).toContain('node --import tsx apps/server/src/way-back/cli.ts ann@example.org');
    expect(written).toContain('More under SIGNIN-19');
    expect(madeFor()).toEqual([]);
  });

  it('makes none for somebody who is no active admin with a password', async () => {
    const ann = await admin('ann');
    await app.addAccount('ben@example.org');
    change(await admin('cas'), { status: 'disabled' });
    change(await admin('dee'), {});
    app.data.logins.delete('dee@example.org');
    for (const name of ['ben', 'cas', 'dee', 'nobody']) {
      written = '';
      expect(await run([`${name}@example.org`])).toBe(1);
      // The same words for all, and which ones there are.
      expect(written).toMatch(/^No link was made\. .*no active admin with a password.*address/);
      expect(written).toContain('  ann@example.org');
      expect(written).not.toContain(name);
    }
    expect(madeFor()).toEqual([]);
    // They are not on the list either, so there is only one and no question.
    answers = [];
    expect(await run()).toBe(0);
    expect(madeFor()).toEqual([byCommand(ann)]);
  });

  it('can tell two apart who have the same address', async () => {
    const [ann, other] = [await admin('ann'), await admin('other')];
    change(ann, { displayName: 'Ann' });
    change(other, { email: 'ann@example.org', displayName: 'Another\u001b[2J\u202e one' });
    answers = ['2'];
    expect(await run(['ann@example.org'])).toBe(0);
    expect(written).toContain('  1  ann@example.org (Ann)\n  2  ann@example.org (Another[2J one)');
    expect(madeFor()).toEqual([byCommand(other)]);
  });

  it.each([
    ['there is no admin at all', () => app.addAccount('ben@example.org')],
    [
      'the only one has no password',
      async () => {
        await admin('ann');
        app.data.logins.clear();
      },
    ],
    [
      'the only one is switched off',
      async () => {
        change(await admin('ann'), { status: 'disabled' });
      },
    ],
  ])('says that the log of the next start has a code when %s', async (_why, given) => {
    await given();
    expect(await run()).toBe(1);
    expect(written).toContain('No active admin has a password');
    expect(written).toContain('Start Unlisted again');
    expect(written).toContain('one-time code');
    expect(written).toContain('More under SIGNIN-19');
    expect(written).not.toContain('sign-in service');
    written = '';
    ways = BOTH;
    await run();
    expect(written).toContain('sign-in service');
  });

  it('says how to switch passwords on again, and opens nothing until then', async () => {
    await admin('ann');
    ways = { password: false, service: SERVICE };
    const notOpened = () => Promise.reject(new Error('Opened'));
    expect(await run([], { open: notOpened })).toBe(1);
    expect(written).toContain('PASSWORD_SIGN_IN');
    expect(written).toContain('More under SIGNIN-19');
  });

  it('makes none where the log of the container would have it', async () => {
    await admin('ann');
    const notOpened = () => Promise.reject(new Error('Opened'));
    expect(await run([], { isInLog: () => true, open: notOpened })).toBe(1);
    expect(written).toContain('docker compose exec unlisted');
    expect(links).toEqual([]);
  });

  it('makes none for an account that has changed after the question', async () => {
    const ann = await admin('ann');
    await admin('cas');
    for (const more of [{ role: 'user' }, { status: 'disabled' }] as const) {
      change(ann, { role: 'admin', status: 'active' });
      beforeMaking = () => {
        change(ann, more);
        return Promise.resolve();
      };
      written = '';
      answers = ['1'];
      expect(await run()).toBe(1);
      expect(written).toContain('has changed in the meantime');
    }
    expect(links).toEqual([]);
  });

  it('repeats only its own words when a setting is wrong or the database cannot be opened', async () => {
    const fails = (error: unknown) => () => {
      throw error;
    };
    const setting = new ProblemError('START-01', 'BASE_URL is required');
    expect(await run([], { readSettings: fails(setting) })).toBe(1);
    expect(written).toMatch(/setting is missing or wrong.*\n\nBASE_URL is required\./);
    expect(written).toContain('More under START-01');
    written = '';
    const closed = new ProblemError('START-09', 'There is no database');
    expect(await run([], { open: () => Promise.reject(closed) })).toBe(1);
    expect(written).toContain('The database cannot be opened: There is no database.');
    expect(written).toContain('More under START-09');
    written = '';
    const other = Object.assign(new Error('/made-up/marker'), { code: 'EACCES' });
    expect(await run([], { open: () => Promise.reject(other) })).toBe(1);
    expect(written).toContain('(EACCES)');
    expect(written).not.toContain('marker');
  });

  it('says that nobody has seen a link when the database fails in between', async () => {
    await admin('ann');
    const busy = Object.assign(new Error('made-up marker'), { code: 'SQLITE_BUSY' });
    beforeMaking = () => Promise.reject(busy);
    expect(await run()).toBe(1);
    expect(written).toContain('(SQLITE_BUSY)');
    expect(written).toContain('Run the command again');
    expect(written).not.toContain('marker');
    expect(open).toEqual([]);
  });

  it.each([[['--help']], [['ann@example.org', 'more']]])(
    'says how it is used when it is called like %j',
    async (typed) => {
      await admin('ann');
      expect(await run(typed)).toBe(1);
      expect(written).toContain('node --import tsx apps/server/src/way-back/cli.ts');
      expect(madeFor()).toEqual([]);
    },
  );
});
