import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RequestReadModel, asPersonId, asRequestRef, type StoredRequests } from '@unlisted/core';
import {
  FakeClock,
  FakeRequestRepository,
  RecordingLogger,
  nothingInDoubt,
  noJobsKnown,
} from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { fixtureHome, fixtureNames, rawFixture } from './fixtures.test-helper.js';
import { readUpstreamRecord } from './index.js';

// What the app stores of the files that upstream really wrote. The fake stands for the databases here.
// `packages/db/src/requests/recorded-states.test.ts` checks that they store the same.

const person = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');

interface ChangingState {
  requests: Record<string, Record<string, unknown>>;
}

async function withRecord(fixture: string) {
  const folder = await mkdtemp(join(tmpdir(), 'unlisted-read-model-'));
  onTestFinished(() => rm(folder, { recursive: true }));
  const home = join(folder, 'person');
  await cp(fixtureHome(fixture), home, { recursive: true });
  const file = join(home, 'state.json');
  const nothing = { fingerprint: undefined, requests: [], waiting: [], mailRead: [] };
  const repository = new FakeRequestRepository();
  const logger = new RecordingLogger();
  const model = new RequestReadModel({
    jobs: noJobsKnown,
    sendings: nothingInDoubt,
    gateway: { readRecord: async () => (await readUpstreamRecord(home)) ?? nothing },
    repository,
    clock: new FakeClock(new Date('2026-12-29T00:00:00Z')),
    logger,
  });
  return {
    file,
    logger,
    repository,
    rebuild: () => model.rebuild(person),
    stored: async (): Promise<StoredRequests> => {
      const stored = await repository.load(person);
      if (stored === undefined) throw new Error('Expected a person');
      return stored;
    },
    /** Changes the record as upstream does: all of it at once. */
    edit: async (change: (state: ChangingState) => void): Promise<void> => {
      const state = JSON.parse(await readFile(file, 'utf8')) as ChangingState;
      change(state);
      await writeFile(file, JSON.stringify(state));
    },
  };
}

const seconds = (value: unknown): Date | undefined =>
  typeof value === 'number' && value > 0 ? new Date(value * 1000) : undefined;

describe('[read-model] what the app stores of a recorded state', () => {
  it.each(fixtureNames())('matches the file of %s, also the second time', async (fixture) => {
    const { requests, mail, brokers } = rawFixture(fixture);
    const { logger, rebuild, stored } = await withRecord(fixture);
    expect(await rebuild()).toMatchObject({ ok: true, before: undefined });

    const first = await stored();
    // What upstream has under a name of its own, beside what it wrote there.
    expect(
      first.requests.map((request) => ({
        ref: request.ref,
        broker: [request.brokerKey, request.brokerName],
        state: [request.state, request.via, request.law],
        times: [request.sentAt, request.dueAt, request.remindedAt, request.noticeDueAt],
        log: [...request.log, request.lastEvent],
        given: [request.theirRef, request.bouncedTo],
      })),
    ).toEqual(
      Object.entries(requests)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([ref, raw]) => {
          const log = raw['log'] as string[];
          return {
            ref,
            broker: [raw['broker'], brokers[String(raw['broker'])]?.['name']],
            state: [raw['state'], raw['via'] ?? 'email', raw['law']],
            times: ['sent_at', 'due_at', 'reminded', 'notice_due'].map((key) => seconds(raw[key])),
            log: [...log, log.at(-1)],
            given: [raw['their_ref'], raw['bounced_to']],
          };
        }),
    );
    expect(first.waiting.filter(({ followUp }) => followUp !== undefined)).toMatchObject(
      mail.map(({ ref, label, subject, body }) => ({ ref, followUp: label, subject, text: body })),
    );

    expect(await rebuild()).toMatchObject({ ok: true });
    expect({ ...(await stored()), version: first.version }).toEqual(first);
    expect(logger.entries).toEqual([]);
  });

  it.each([
    ['damaged', (file: string) => writeFile(file, '{"requests": {'), 'cannot-read'],
    ['empty', (file: string) => writeFile(file, ''), 'cannot-read'],
    ['missing', (file: string) => rm(file), 'lost'],
  ])('stays as it is when the file is %s, with a problem', async (_case, spoil, problem) => {
    const { file, logger, rebuild, stored } = await withRecord('v1228');
    await rebuild();
    const before = await stored();
    expect(before.requests).toHaveLength(16);
    await spoil(file);
    expect(await rebuild()).toEqual({ ok: false, problem });
    expect(await stored()).toEqual(before);
    expect(logger.entries).toMatchObject([{ level: 'error', fields: { personId: person } }]);
  });

  it('keeps each letter that went after upstream dropped its text', async () => {
    const { repository, rebuild, edit } = await withRecord('v1228');
    const { requests } = rawFixture('v1228');
    const [ref = '', raw] =
      Object.entries(requests).find(
        ([, { state, via }]) => state === 'sent' && via === undefined,
      ) ?? [];
    const found = () => repository.find(person, asRequestRef(ref));
    await rebuild();
    const { sent } = (await found()) ?? {};
    expect(sent).toMatchObject([{ subject: raw?.['subject'], text: raw?.['body'] }]);

    // What upstream leaves after the broker asked for its form, and that was submitted.
    await edit(({ requests: now }) => {
      const request = now[ref] ?? {};
      Object.assign(request, { via: 'form', body: 'For the form', subject: 'Form' });
      delete request['email_body'];
      delete request['form_previous'];
    });
    expect(await rebuild()).toMatchObject({ ok: true });
    expect(await found()).toMatchObject({
      request: { via: 'form', formText: 'For the form' },
      sent,
    });
    expect((await rebuild()).ok).toBe(true);
    expect((await found())?.sent).toEqual(sent);
  });

  it('takes no notice of a field that a later upstream adds', async () => {
    const { file, rebuild, stored, edit } = await withRecord('v1228');
    await rebuild();
    const before = await stored();
    const asFound = await readFile(file, 'utf8');
    await edit(({ requests }) => {
      for (const request of Object.values(requests)) {
        request['numbers'] = [{ number: 'CASE-77', from: 'privacy@broker.example.org' }];
      }
    });
    expect(await rebuild()).toMatchObject({ ok: true });
    const { version, readFrom, ...after } = await stored();
    expect(version).not.toBe(before.version);
    expect(readFrom).not.toBe(before.readFrom);
    expect(await readFile(file, 'utf8')).not.toBe(asFound);
    expect({ ...before, ...after }).toEqual(before);
    expect(JSON.stringify(after)).not.toContain('CASE-77');
  });
});
