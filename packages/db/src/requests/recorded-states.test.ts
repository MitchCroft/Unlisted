import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  RequestReadModel,
  asRequestRef,
  type RequestChanges,
  type RequestRepository,
} from '@unlisted/core';
import { FakeClock, RecordingLogger } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import {
  fixtureHome,
  fixtureNames,
  rawFixture,
} from '../../../upstream-adapter/src/state/fixtures.test-helper.js';
import type { SqliteAppDatabase } from '../open-database.js';
import { START, withTempFolder } from '../test-support.js';
import { createRequestRepository } from './index.js';
import { CONTRACT_PEOPLE, ann, ben } from './request-repository-contract.js';
import { readFolder, seedPeople, testDatabases } from './test-support.js';

// What upstream really wrote, through the real reader and into real databases.

interface Rebuilding {
  readonly repository: RequestRepository;
  readonly logger: RecordingLogger;
  readonly model: RequestReadModel;
  /** What each rebuild has written. */
  readonly written: RequestChanges[];
  /** The file that upstream keeps the record in. */
  readonly file: string;
  /** Changes the record as upstream does: all of it at once. */
  readonly edit: (change: (state: RawState) => void) => Promise<void>;
}

interface RawState {
  requests: Record<string, Record<string, unknown>>;
}

const databases = testDatabases();

const seconds = (value: unknown): Date | undefined =>
  typeof value === 'number' && value > 0 ? new Date(value * 1000) : undefined;
describe.each(databases)('[read-model] recorded states in %s', (_name, open) => {
  async function withRecord(
    fixture: string,
    run: (rebuilding: Rebuilding, database: SqliteAppDatabase) => Promise<void>,
  ): Promise<void> {
    const database = await open();
    try {
      await seedPeople(database, CONTRACT_PEOPLE);
      await withTempFolder(async (folder) => {
        const home = join(folder, 'person');
        await cp(fixtureHome(fixture), home, { recursive: true });
        const file = join(home, 'state.json');
        const repository = createRequestRepository(database);
        const written: RequestChanges[] = [];
        const logger = new RecordingLogger();
        const model = new RequestReadModel({
          gateway: { readRecord: () => readFolder(home) },
          repository: {
            load: (person) => repository.load(person),
            save: (person, basedOn, changes) => {
              written.push(changes);
              return repository.save(person, basedOn, changes);
            },
          },
          clock: new FakeClock(START),
          logger,
        });
        const edit = async (change: (state: RawState) => void): Promise<void> => {
          const state = JSON.parse(await readFile(file, 'utf8')) as RawState;
          change(state);
          await writeFile(file, JSON.stringify(state));
        };
        await run({ repository, logger, model, written, file, edit }, database);
      });
    } finally {
      await database.close();
    }
  }

  it.each(fixtureNames())('match %s, and a second rebuild changes nothing', async (fixture) => {
    await withRecord(fixture, async ({ repository, model, logger, written }) => {
      const { requests, mail, brokers } = rawFixture(fixture);
      expect(await model.rebuild(ann)).toMatchObject({ ok: true, before: undefined });

      const stored = await repository.load(ann);
      // The columns that upstream has under a name of its own, beside what it wrote there.
      expect(
        stored.requests.map((request) => ({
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
              times: ['sent_at', 'due_at', 'reminded', 'notice_due'].map((key) =>
                seconds(raw[key]),
              ),
              log: [...log, log.at(-1)],
              given: [raw['their_ref'], raw['bounced_to']],
            };
          }),
      );
      expect(stored.waiting.filter(({ followUp }) => followUp !== undefined)).toMatchObject(
        mail.map(({ ref, label, subject, body }) => ({
          ref,
          followUp: label,
          subject,
          text: body,
        })),
      );
      const list = await repository.list(ann);
      expect(list.requests).toHaveLength(Object.keys(requests).length);
      expect(list.damaged).toEqual([]);

      expect(await model.rebuild(ann)).toMatchObject({ ok: true });
      expect({ ...(await repository.load(ann)), version: stored.version }).toEqual(stored);
      expect(written[1]).toMatchObject({ changed: [], removed: [], waiting: undefined, sent: [] });
      expect(logger.entries).toEqual([]);
    });
  });

  it.each([
    ['damaged', (file: string) => writeFile(file, '{"requests": {'), 'cannot-read'],
    ['empty', (file: string) => writeFile(file, ''), 'cannot-read'],
    ['missing', (file: string) => rm(file), 'lost'],
  ])('stay as they are when the file is %s, with a problem', async (_case, spoil, problem) => {
    await withRecord('v1228', async ({ repository, model, logger, file }) => {
      await model.rebuild(ann);
      const before = await repository.load(ann);
      expect(before.requests).toHaveLength(16);
      await spoil(file);
      expect(await model.rebuild(ann)).toEqual({ ok: false, problem });
      expect(await repository.load(ann)).toEqual(before);
      expect(logger.entries).toMatchObject([{ level: 'error', fields: { personId: ann } }]);
    });
  });

  it('keep each letter that went after upstream dropped its text', async () => {
    await withRecord('v1228', async ({ repository, model, edit }) => {
      const { requests } = rawFixture('v1228');
      const [ref = '', raw] =
        Object.entries(requests).find(
          ([, { state, via }]) => state === 'sent' && via === undefined,
        ) ?? [];
      await model.rebuild(ann);
      const { sent } = (await repository.find(ann, asRequestRef(ref))) ?? {};
      expect(sent).toMatchObject([{ subject: raw?.['subject'], text: raw?.['body'] }]);

      // What upstream leaves after the broker asked for its form, and that was submitted.
      await edit(({ requests: now }) => {
        const request = now[ref] ?? {};
        Object.assign(request, { via: 'form', body: 'For the form', subject: 'Form' });
        delete request['email_body'];
        delete request['form_previous'];
      });
      expect(await model.rebuild(ann)).toMatchObject({ ok: true });
      expect(await repository.find(ann, asRequestRef(ref))).toMatchObject({
        request: { via: 'form', formText: 'For the form' },
        sent,
      });
      expect((await model.rebuild(ann)).ok).toBe(true);
      expect((await repository.find(ann, asRequestRef(ref)))?.sent).toEqual(sent);
    });
  });

  it('of one person leave the rows of another alone, although the references are equal', async () => {
    await withRecord('v1228', async ({ repository, model, edit }) => {
      await model.rebuild(ben);
      const before = await repository.load(ben);
      await model.rebuild(ann);
      await edit(({ requests }) => {
        for (const request of Object.values(requests)) request['state'] = 'done';
      });
      await model.rebuild(ann);
      const states = new Set((await repository.list(ann)).requests.map(({ state }) => state));
      expect(states).toEqual(new Set(['done']));
      expect(await repository.load(ben)).toEqual(before);
    });
  });

  it('take no notice of a field that a later upstream adds', async () => {
    await withRecord('v1228', async ({ repository, model, edit }) => {
      await model.rebuild(ann);
      const before = await repository.load(ann);
      await edit(({ requests }) => {
        for (const request of Object.values(requests)) {
          request['numbers'] = { 'CASE-77': 'privacy@broker.example.org' };
        }
      });
      expect(await model.rebuild(ann)).toMatchObject({ ok: true });
      const { version, fingerprint, ...after } = await repository.load(ann);
      expect(fingerprint).not.toBe(before.fingerprint);
      expect({ ...after, version: before.version, fingerprint: before.fingerprint }).toEqual(
        before,
      );
      expect(JSON.stringify(after)).not.toContain('CASE-77');
      expect(version).not.toBe('');
    });
  });
});
