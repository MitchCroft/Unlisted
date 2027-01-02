import {
  REFUSAL_STEP_MS,
  asPersonId,
  storeMailTest,
  type ErrorAnswer,
  type MailTestResult,
  type MailboxAnswer,
  type PersonAnswer,
} from '@unlisted/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NOBODY,
  ZOE,
  admin,
  manager,
  owner,
  stranger,
  viewer,
  world as startWorld,
  type World,
} from '../people/people-world.test-helper.js';

/** All data is synthetic, and nothing here connects to a mail server. */

const PASSWORD = 'marker-password';
const SETTINGS = {
  username: 'zoe@example.org',
  sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
  reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
} as const;
const URL = `/api/people/${ZOE}/mailbox`;
const PASSED: MailTestResult = { state: 'passed', refused: 0 };

let world: World;
beforeEach(async () => {
  world = await startWorld();
  await world.addPerson();
});

const save = (more: object = {}, who = owner) =>
  world.ask(who, 'PUT', URL, { settings: SETTINGS, password: PASSWORD, ...more });
/** When a mail server cannot be used, the answer waits. */
const refusedServer = async (more: object = {}) => {
  const saving = save(more);
  // The request itself does not wait for these timers.
  await vi.waitFor(() => {
    expect(world.timers.count).toBeGreaterThan(0);
  });
  await world.timers.advance(REFUSAL_STEP_MS);
  return saving;
};
const show = async () => (await world.ask(owner, 'GET', URL)).json<MailboxAnswer>();
/** As the worker does when the job has ended. */
const endTest = async (result: MailTestResult): Promise<void> => {
  const [stored] = await world.credentialRepository.listMailConnections(ZOE);
  if (stored?.sealedSecret === undefined) throw new Error('expected a mailbox');
  const job = await world.jobRepository.claimNext({
    mark: 'mark',
    startedAt: new Date(0),
    except: [],
  });
  if (job?.kind !== 'test_mailbox') throw new Error('expected a test');
  const test = storeMailTest(result, new Date('2026-12-31T12:00:00Z'));
  await world.credentialRepository.recordMailTest(ZOE, stored.id, stored.sealedSecret, test);
  const end = { state: 'done', exitCode: undefined, finishedAt: new Date(0) } as const;
  await world.jobRepository.finish({ id: job.id, mark: 'mark' }, end);
};
const connect = async (): Promise<void> => {
  expect((await save()).statusCode).toBe(200);
  await endTest(PASSED);
};

describe('[mail-connection] the mailbox of a person over HTTP', () => {
  it('is saved, tested in the background, changed, tested again and taken away', async () => {
    expect(await show()).toEqual({ state: 'none', test: { state: 'never' } });
    const saved = await save();
    expect([saved.statusCode, saved.json()]).toEqual([
      200,
      { state: 'saved', settings: SETTINGS, test: { state: 'running' } },
    ]);
    const [stored] = await world.credentialRepository.listMailConnections(ZOE);
    expect(world.jobRepository.queued).toMatchObject([
      { personId: ZOE, kind: 'test_mailbox', arguments: { mailbox: stored?.id } },
    ]);
    await endTest(PASSED);
    expect((await show()).test).toEqual({ state: 'passed', at: '2026-12-31T12:00:00.000Z' });

    const folders = await world.ask(owner, 'PUT', `${URL}/mailboxes`, { mailboxes: ['INBOX'] });
    expect([folders.statusCode, folders.json()]).toEqual([
      200,
      {
        state: 'saved',
        settings: { ...SETTINGS, mailboxes: ['INBOX'] },
        test: { state: 'running' },
      },
    ]);
    await endTest({ state: 'failed', refused: 1, about: 'sending', problem: 'wrong-password' });
    expect((await show()).test).toMatchObject({
      state: 'failed',
      about: 'sending',
      problem: 'wrong-password',
      problemCode: 'MAILBOX-02',
    });
    const again = await world.ask(owner, 'POST', `${URL}/test`);
    expect(again.json()).toMatchObject({ test: { state: 'running' } });

    const removed = await world.ask(owner, 'DELETE', URL);
    expect([removed.statusCode, removed.body]).toEqual([204, '']);
    expect((await show()).state).toBe('none');
    expect((await world.ask(owner, 'DELETE', URL)).statusCode).toBe(204);
    expect(world.written().map(({ action, accountId }) => [action, accountId])).toEqual(
      ['mailbox-connected', 'mailbox-changed', 'mailbox-removed'].map((action) => [
        action,
        owner.accountId,
      ]),
    );
  });

  it('has no test and no folders to choose while there is none', async () => {
    for (const [method, url, body] of [
      ['POST', `${URL}/test`, undefined],
      ['PUT', `${URL}/mailboxes`, { mailboxes: ['INBOX'] }],
    ] as const) {
      expect((await world.ask(owner, method, url, body)).statusCode, url).toBe(404);
    }
  });
});

describe('[mailbox] the choice to send every letter by hand, over HTTP', () => {
  const choose = (byHand: unknown, who = owner) =>
    world.ask(who, 'PUT', `${URL}/by-hand`, { byHand });
  const NONE = { state: 'none', test: { state: 'never' } };

  it('is kept until somebody changes it or connects a mailbox', async () => {
    const chosen = await choose(true);
    expect([chosen.statusCode, chosen.json()]).toEqual([200, { ...NONE, sendsByHand: true }]);
    expect(await show()).toEqual({ ...NONE, sendsByHand: true });
    expect((await choose(false)).json()).toEqual(NONE);
    await choose(true);
    await save();
    expect(await show()).not.toHaveProperty('sendsByHand');
    expect(world.written().map(({ action, details }) => [action, details])).toEqual([
      ['sending-by-hand-switched', { on: true }],
      ['sending-by-hand-switched', { on: false }],
      ['sending-by-hand-switched', { on: true }],
      ['mailbox-connected', {}],
    ]);
  });

  it('is only a yes or a no', async () => {
    for (const other of [undefined, null, 'true', 1]) {
      expect((await choose(other)).statusCode).toBe(400);
    }
    expect(await show()).toEqual(NONE);
  });
});

describe('[isolation-rule-6] the password of a mailbox', () => {
  it('is in no answer, no line of the log, no job and no entry of the audit trail', async () => {
    const answers = [await save(), await save({ password: `${PASSWORD}-2` })];
    answers.push(await save({ settings: { ...SETTINGS, password: PASSWORD } }));
    answers.push(await save({ password: `${PASSWORD}-ü` }));
    answers.push(await save({ password: PASSWORD.repeat(80) }));
    answers.push(await save({ password: PASSWORD.repeat(400) }));
    answers.push(await save({ password: { [PASSWORD]: PASSWORD } }));
    answers.push(await save({ [PASSWORD]: PASSWORD }));
    world.names.set('smtp.example.org', new Error(PASSWORD));
    answers.push(await refusedServer());
    world.credentialRepository.listMailConnections = () => Promise.reject(new Error(PASSWORD));
    answers.push(await refusedServer(), await world.ask(owner, 'GET', URL));
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([
      200, 200, 400, 400, 400, 400, 400, 400, 409, 409, 500,
    ]);
    for (const { body, headers } of answers) {
      expect(body + JSON.stringify(headers)).not.toContain('marker');
    }
    expect(world.logger.entries.length).toBeGreaterThan(0);
    expect(world.logger.contains('marker')).toBe(false);
    expect(JSON.stringify(world.jobRepository.queued)).not.toContain('marker');
    expect(JSON.stringify(world.written())).not.toContain('marker');
  });

  it('is stored only sealed, and never where a page or a job could find it', async () => {
    await save();
    const [stored] = await world.credentialRepository.listMailConnections(ZOE);
    expect(stored?.sealedSecret).toBeDefined();
    expect(JSON.stringify(stored)).not.toContain('marker');
  });
});

describe('[mail-connection] what is refused about a mailbox', () => {
  const refusal = async (response: ReturnType<typeof save>) => {
    const { statusCode, headers, body } = await response;
    return { headers, statusCode, answer: JSON.parse(body) as ErrorAnswer };
  };

  it('names the fields as they were sent, all of them at once', async () => {
    const sending = { ...SETTINGS.sending, host: 'http://marker.example.org' };
    const settings = { ...SETTINGS, sending };
    const { statusCode, answer } = await refusal(save({ settings, password: '' }));
    expect(statusCode).toBe(400);
    expect(answer.problems?.map(({ field }) => field)).toEqual([
      'settings.sending.host',
      'password',
    ]);
    expect(JSON.stringify(answer)).not.toContain('marker');
  });

  it('has a code for a port of the app itself', async () => {
    const reading = { ...SETTINGS.reading, port: 3000 };
    const { statusCode, answer } = await refusal(save({ settings: { ...SETTINGS, reading } }));
    expect(statusCode).toBe(400);
    expect(answer).toMatchObject({
      problemCode: 'MAILBOX-01',
      problems: [{ field: 'settings.reading.port' }],
    });
  });

  it('says that a provider or a server cannot be used, and saves nothing', async () => {
    const username = ['zoe', 'outlook.com'].join('@');
    const provider = await refusal(save({ settings: { ...SETTINGS, username } }));
    expect(provider).toMatchObject({
      statusCode: 409,
      answer: { reason: 'mail-provider-unsupported', details: {} },
    });
    expect(provider.answer.message).toContain('Microsoft');
    world.names.set('imap.example.org', ['10.0.0.7']);
    const server = await refusal(refusedServer());
    expect(server).toMatchObject({
      statusCode: 409,
      answer: { reason: 'mail-server-unusable', details: { server: 'reading' } },
    });
    world.names.set('imap.example.org', []);
    expect((await refusal(refusedServer())).answer).toEqual(server.answer);
    expect((await show()).state).toBe('none');
  });

  it('[abuse-limits] asks to wait after too many tries', async () => {
    let last = await refusal(save());
    for (let tries = 0; last.statusCode === 200 && tries < 100; tries += 1) {
      last = await refusal(save());
    }
    expect(last).toMatchObject({ statusCode: 429, answer: { reason: 'wait' } });
    if (last.answer.reason !== 'wait') throw new Error('expected a wait');
    const { seconds } = last.answer.details;
    expect(last.headers['retry-after']).toBe(String(seconds));
    await world.timers.advance(seconds * 1000);
    expect((await save()).statusCode).toBe(200);
  });

  it('says that what is stored about the person has to be entered again', async () => {
    world.people.makeUnreadable(ZOE);
    expect((await refusal(save())).answer).toMatchObject({ reason: 'unreadable' });
  });
});

describe('[isolation-rule-2] who may do what with a mailbox', () => {
  const CHANGES = [
    ['PUT', URL, { settings: SETTINGS, password: PASSWORD }],
    ['PUT', `${URL}/mailboxes`, { mailboxes: ['INBOX'] }],
    ['POST', `${URL}/test`, undefined],
    ['DELETE', URL, undefined],
    ['PUT', `${URL}/by-hand`, { byHand: true }],
  ] as const;

  it.each(CHANGES)('only the owner: %s %s', async (method, url, body) => {
    await connect();
    const before = await world.credentialRepository.listMailConnections(ZOE);
    const helper = await world.ask(manager, method, url, body);
    expect(helper.statusCode).toBe(403);
    expect(helper.json()).toMatchObject({ reason: 'only-the-owner', details: {} });
    expect((await world.ask(viewer, method, url, body)).statusCode).toBe(403);
    const none = await world.ask(owner, method, url.replace(ZOE, NOBODY), body);
    for (const who of [stranger, admin]) {
      const response = await world.ask(who, method, url, body);
      expect([response.statusCode, response.body]).toEqual([404, none.body]);
    }
    expect(await world.credentialRepository.listMailConnections(ZOE)).toEqual(before);
  });
});

describe('[onboarding] finishing the set-up over HTTP', () => {
  const finish = (byHand: boolean, who = owner) =>
    world.ask(who, 'POST', `/api/people/${ZOE}/set-up`, { byHand });
  const consent = { givenBy: owner.accountId, givenAt: new Date(0), wording: 'I agree' };
  const agree = () => world.people.addConsent(ZOE, 1, { ...consent, givenFor: 'self' });
  const setUp = async () =>
    (await world.ask(owner, 'GET', `/api/people/${ZOE}`)).json<PersonAnswer>().setUp;
  const letters = () => world.jobRepository.queued.filter(({ kind }) => kind === 'prepare');

  it('needs a yes first, and then a good test or letters by hand', async () => {
    const early = await finish(true);
    expect([early.statusCode, early.json<ErrorAnswer>().reason]).toEqual([409, 'no-consent']);
    await agree();
    expect(await setUp()).toBe('mailbox');
    const refused = async () => {
      const response = await finish(false);
      expect([response.statusCode, response.json<ErrorAnswer>().reason]).toEqual([
        409,
        'set-up-not-finished',
      ]);
    };
    await refused();
    await save();
    await refused();
    await endTest({ state: 'failed', refused: 0, about: 'reading', problem: 'bad-certificate' });
    await refused();
    expect(await setUp()).toBe('mailbox');
    expect(letters()).toEqual([]);

    await world.ask(owner, 'POST', `${URL}/test`);
    await endTest(PASSED);
    expect(await setUp()).toBe('reply-texts');
    const done = await finish(false);
    expect([done.statusCode, done.json<PersonAnswer>().setUp]).toEqual([200, 'none']);
    expect(letters()).toMatchObject([{ personId: ZOE, arguments: {} }]);
  });

  it('works by hand without a mailbox, also for a helper who manages the person', async () => {
    await agree();
    const done = await finish(true, manager);
    expect([done.statusCode, done.json<PersonAnswer>()]).toMatchObject([200, { setUp: 'none' }]);
    expect(letters()).toHaveLength(1);
  });

  it('[mailbox] remembers that the owner sends by hand, and not when a helper finished it', async () => {
    await agree();
    await finish(true, manager);
    expect(await show()).not.toHaveProperty('sendsByHand');

    const other = await startWorld();
    await other.addPerson();
    await other.people.addConsent(ZOE, 1, { ...consent, givenFor: 'self' });
    await other.ask(owner, 'POST', `/api/people/${ZOE}/set-up`, { byHand: true });
    const answer = await other.ask(owner, 'GET', URL);
    expect(answer.json()).toMatchObject({ state: 'none', sendsByHand: true });
    expect(other.written().map(({ action }) => action)).toContain('sending-by-hand-switched');
  });

  it('[mailbox] does not ask for a mailbox once the owner has chosen to send by hand', async () => {
    await agree();
    await connect();
    await world.ask(owner, 'DELETE', URL);
    expect(await setUp()).toBe('reply-texts');
    await world.ask(owner, 'PUT', `${URL}/by-hand`, { byHand: false });
    expect(await setUp()).toBe('mailbox');
  });

  it('[mailbox] remembers nothing when the set-up does not end', async () => {
    expect((await finish(true)).statusCode).toBe(409);
    expect(await show()).not.toHaveProperty('sendsByHand');
  });

  it('does not count a test from before the mailbox was changed', async () => {
    await agree();
    await connect();
    await save({ password: 'marker-other' });
    expect((await finish(false)).statusCode).toBe(409);
    expect(await setUp()).toBe('mailbox');
  });

  it('writes the letters once, however often somebody presses', async () => {
    await agree();
    // As slow as a database, so that all of them come before the first is done.
    const note = world.people.noteSetUpFinished.bind(world.people);
    world.people.noteSetUpFinished = async (personId) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return note(personId);
    };
    const pressed = await Promise.all([finish(true), finish(true), finish(true)]);
    expect(pressed.map(({ statusCode }) => statusCode)).toEqual([200, 200, 200]);
    expect((await finish(true)).statusCode).toBe(200);
    expect(letters()).toHaveLength(1);
  });

  it('stays finished when the mailbox goes, and asks again for a consent that is missing', async () => {
    await agree();
    await connect();
    await finish(false);
    await world.ask(owner, 'DELETE', URL);
    expect(await setUp()).toBe('none');
    await world.ask(owner, 'DELETE', `/api/people/${ZOE}/consent`);
    expect(await setUp()).toBe('consent');
  });

  it('starts no job where the app has no letters', async () => {
    const id = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a02');
    const profile = { name: 'Lin Example', email: 'lin@example.org', place: 'china' };
    await world.addPerson(id, { profile, consent: { ...consent, givenFor: 'self' } });
    const done = await world.ask(owner, 'POST', `/api/people/${id}/set-up`, { byHand: true });
    expect([done.statusCode, done.json<PersonAnswer>()]).toMatchObject([
      200,
      { setUp: 'none', hasLetters: false },
    ]);
    expect(letters()).toEqual([]);
  });

  it('is not finished when the job for the letters is refused, and asks to wait', async () => {
    await agree();
    // The jobs of a person are limited together, and others can have used them up.
    for (let count = 0; count < 12; count += 1) {
      const body = { basedOn: count + 1, details: { name: `Zoe ${String(count)}`, ...DETAILS } };
      await world.ask(owner, 'PUT', `/api/people/${ZOE}/details`, body);
    }
    const { profileVersion } = (await world.people.find(ZOE)) ?? { profileVersion: 0 };
    await world.people.addConsent(ZOE, profileVersion, { ...consent, givenFor: 'self' });
    const response = await finish(true);
    expect([response.statusCode, response.json<ErrorAnswer>().reason]).toEqual([429, 'wait']);
    expect(await setUp()).toBe('mailbox');
  });

  it('[isolation-rule-2] is refused to everybody else', async () => {
    await agree();
    expect((await finish(true, viewer)).statusCode).toBe(403);
    expect((await finish(true, stranger)).statusCode).toBe(404);
    expect((await finish(true, admin)).statusCode).toBe(404);
    expect(letters()).toEqual([]);
  });
});

const DETAILS = {
  email: 'zoe@example.org',
  city: 'York',
  country: 'United Kingdom',
  place: 'uk',
} as const;
