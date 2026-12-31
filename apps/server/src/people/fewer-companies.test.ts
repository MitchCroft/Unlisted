import type { JobKind, NewJob } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import {
  BY_HAND,
  REMINDER,
  approve,
  at,
  begin,
  finish,
  over,
  page,
  ready,
  store,
  url,
} from '../letters/letters-world.test-helper.js';
import { STARTS } from '../worker/job-starts.js';
import { ZOE, manager, owner, type World } from './people-world.test-helper.js';

const FEWER = { startingSet: 'people-search' } as const;
const TAKE_OUT = { kind: 'prepare', arguments: { atMostLetters: 0, atMostForms: 0 } };

const choose = async (it: World, body: object, who = owner) => {
  const response = await it.ask(who, 'PUT', `/api/people/${ZOE}/choices`, body);
  expect(response.statusCode, response.body).toBe(200);
  expect(await it.people.find(ZOE)).toMatchObject(body);
  return response;
};
const addJob = (it: World, id: string, kind: JobKind, createdAt = at(1)) =>
  it.jobRepository.add({
    ...{ id, personId: ZOE, kind, arguments: {}, requestedBy: owner.accountId, createdAt },
  } as unknown as NewJob);

describe('[review-approve] [manual-send] after somebody chose fewer companies', () => {
  it.each([
    ['the owner', owner],
    ['a helper who may manage', manager],
  ])('one job takes out what is not chosen, also for %s', async (_, who) => {
    const it = await ready();
    await choose(it, FEWER, who);
    // It writes nothing new, and no job that sends is there.
    expect(it.jobRepository.queued).toMatchObject([{ ...TAKE_OUT, requestedBy: who.accountId }]);
    // Saved once more, or with another name: they are not fewer than before.
    await choose(it, { ...FEWER, displayName: 'Mum' }, who);
    expect(it.jobRepository.queued).toHaveLength(1);
  });

  it('"Send" is off until that is done, and the first press then sends the rest', async () => {
    const it = await ready();
    await choose(it, FEWER);
    expect((await page(it)).whyNotSend).toBe('not-chosen');
    const job = await begin(it);
    expect((await page(it)).whyNotSend).toBe('not-chosen');
    await store(it, [REMINDER]);
    await finish(it, job);
    expect((await page(it)).whyNotSend).toBeUndefined();
    await approve(it);
    expect(it.jobRepository.queued.map(({ kind }) => kind)).toEqual(['prepare', 'send_approved']);
  });

  it.each(['cut-off', 'upstream', 'not-allowed'] as const)(
    'keeps "Send" off after a job that ended with %s, until one after it has done its work',
    async (failure) => {
      const it = await ready();
      await choose(it, FEWER);
      await finish(it, await begin(it), failure);
      const why = async () => (await page(it)).whyNotSend;
      expect(await why()).toBe('not-chosen');
      // Another kind of job takes nothing out.
      await addJob(it, 'job-other', 'read_replies', it.clock.now());
      await finish(it, await begin(it));
      expect(await why()).toBe('not-chosen');
      expect((await it.ask(owner, 'POST', url('/not-chosen'))).statusCode).toBe(200);
      await finish(it, await begin(it), failure);
      expect(await why()).toBe('not-chosen');
      // One that also writes letters takes out as well, once it is done.
      await addJob(it, 'job-later', 'prepare', it.clock.now());
      const later = await begin(it);
      expect(await why()).toBe('not-chosen');
      await finish(it, later);
      expect(await why()).toBeUndefined();
    },
  );

  it('starts nothing for more companies, the same ones or another name', async () => {
    const it = await ready();
    await choose(it, { startingSet: 'all' });
    await choose(it, { displayName: 'Mum' });
    await choose(it, FEWER);
    await finish(it, await begin(it));
    const asked = await it.ask(owner, 'PUT', `/api/people/${ZOE}/choices`, { startingSet: 'all' });
    const { details } = asked.json<{ readonly details: object }>();
    const all = { startingSet: 'all', moreCompanies: details };
    expect((await it.ask(owner, 'PUT', `/api/people/${ZOE}/choices`, all)).statusCode).toBe(200);
    expect(it.jobRepository.queued).toHaveLength(1);
  });

  it('looks at the choice for work contacts too', async () => {
    const it = await ready();
    await it.people.changeSettings(ZOE, { workContacts: true });
    await choose(it, { workContacts: false });
    expect(it.jobRepository.queued).toMatchObject([TAKE_OUT]);
  });

  it('starts nothing when no first letter waits, unless letters are being written', async () => {
    const it = await ready(undefined, [REMINDER]);
    await choose(it, FEWER);
    expect(it.jobRepository.queued).toEqual([]);

    const writing = await ready(undefined, []);
    await addJob(writing, 'job-1', 'prepare');
    await begin(writing);
    await choose(writing, FEWER);
    expect(writing.jobRepository.queued.slice(1)).toMatchObject([TAKE_OUT]);
  });

  it('counts a letter that is sent by hand', async () => {
    const it = await ready(undefined, [BY_HAND]);
    await choose(it, FEWER);
    expect(it.jobRepository.queued).toMatchObject([TAKE_OUT]);
  });

  it('leaves it to a job that waits, and not to one that runs, which may know the choice from before', async () => {
    const it = await ready();
    await it.people.changeSettings(ZOE, { workContacts: true });
    await choose(it, { workContacts: false });
    await begin(it);
    await choose(it, FEWER);
    expect(it.jobRepository.queued).toMatchObject([TAKE_OUT, TAKE_OUT]);

    const waiting = await ready();
    await addJob(waiting, 'job-1', 'prepare');
    await choose(waiting, FEWER);
    expect(waiting.jobRepository.queued).toHaveLength(1);
  });

  it('saves the choice also when a send is on, which then stops by itself', async () => {
    const it = await ready();
    await approve(it);
    await choose(it, FEWER);
    expect(it.jobRepository.queued.map(({ kind }) => kind)).toEqual(['send_approved']);
    await over(it, {}, { stopped: 'not-chosen', failure: 'nothing-sent' });
    expect((await page(it)).whyNotSend).toBe('not-chosen');
    expect((await it.ask(owner, 'POST', url('/not-chosen'))).statusCode).toBe(200);
  });

  it('[abuse-limits] saves the choice also when no more jobs can start, and the log says so', async () => {
    const it = await ready();
    for (let turn = 0; turn < STARTS.atOnce; turn += 1) {
      await it.people.changeSettings(ZOE, { startingSet: 'all' });
      await choose(it, FEWER);
      await finish(it, await begin(it));
    }
    await it.people.changeSettings(ZOE, { startingSet: 'all' });
    await choose(it, FEWER);
    expect(it.jobRepository.queued).toHaveLength(STARTS.atOnce);
    expect(it.logger.entries.at(-1)).toMatchObject({
      level: 'info',
      fields: { personId: ZOE, reason: 'too-often' },
    });
  });

  it('saves the choice also when the job cannot be saved, and the log says so', async () => {
    const it = await ready();
    it.jobRepository.add = () => Promise.reject(new Error('The database is gone'));
    await choose(it, FEWER);
    expect(it.logger.entries.at(-1)).toMatchObject({ level: 'error', fields: { personId: ZOE } });
  });
});
