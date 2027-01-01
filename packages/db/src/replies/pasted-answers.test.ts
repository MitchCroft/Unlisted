import { asAccountId, asJobId, asPersonId, asRequestRef } from '@unlisted/core';
import type {
  AccountId,
  JobId,
  JobState,
  ListedForm,
  PastedAnswer,
  PastedAnswerRepository,
  PersonId,
  WaitingFormRepository,
} from '@unlisted/core';
import { FakePastedAnswerRepository, FakeWaitingFormRepository } from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteAppDatabase } from '../open-database.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { createPastedAnswerRepository, createWaitingFormRepository } from './index.js';

const owner = asAccountId('account-owner');
const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
const ben = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
const nobody = asPersonId('b52e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');
const PEOPLE: readonly (readonly [PersonId, AccountId])[] = [
  [ann, owner],
  [ben, owner],
];
const AT = new Date('2026-12-31T12:00:00.123Z');
const BEFORE = new Date(AT.getTime() - 1);
const LATER = new Date(AT.getTime() + 1);
const [REF, OTHER] = [asRequestRef('req-00000001'), asRequestRef('req-00000002')];
const TEXT = 'We need a copy\nof your passport. 護照';
const [ONE, TWO, THREE] = [asJobId('job-1'), asJobId('job-2'), asJobId('job-3')];

const answer = (jobId: JobId = ONE, more: Partial<PastedAnswer> = {}): PastedAnswer => ({
  ...{ jobId, ref: REF, pastedBy: owner, pastedAt: AT, text: TEXT },
  ...more,
});

interface Harness {
  readonly repository: PastedAnswerRepository;
  readonly forms: WaitingFormRepository;
  readonly addJob: (personId: PersonId, jobId: JobId, state: JobState) => Promise<void>;
  /** Everything that is stored of these tables, as one text. */
  readonly stored: () => Promise<string>;
  readonly removePerson: (personId: PersonId) => Promise<void>;
  readonly close: () => Promise<void>;
}
const databases = testDatabases();
const harnesses: readonly (readonly [string, () => Promise<Harness>])[] = [
  [
    'the fakes',
    () => {
      const states = new Map<string, JobState>();
      const ids = new Set(PEOPLE.map(([id]) => id));
      const find = (personId: PersonId, jobId: JobId) => {
        const state = states.get(`${personId} ${jobId}`);
        return Promise.resolve(state && { state });
      };
      const [repository, forms] = [
        new FakePastedAnswerRepository({ find }, ids),
        new FakeWaitingFormRepository(ids),
      ];
      return Promise.resolve({
        ...{ repository, forms },
        addJob: (personId, jobId, state) => {
          states.set(`${personId} ${jobId}`, state);
          return Promise.resolve();
        },
        stored: () => Promise.resolve(JSON.stringify(repository.texts)),
        removePerson: (personId) => {
          repository.removePerson(personId);
          forms.removePerson(personId);
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
      });
    },
  ],
  ...databases.map(
    ([name, open]) =>
      [
        name,
        async () => {
          const database = await open();
          await seedPeople(database, PEOPLE);
          const { db, schema, close } = database;
          return {
            repository: createPastedAnswerRepository(database),
            forms: createWaitingFormRepository(database),
            addJob: async (personId: PersonId, id: JobId, state: JobState) => {
              const job = { id, personId, kind: 'act', arguments: {}, createdAt: AT } as const;
              await db.insert(schema.job).values({ ...job, state, sequence: 1 });
            },
            stored: async () =>
              JSON.stringify([
                await db.select().from(schema.pastedReply),
                await db.select().from(schema.seenMail),
              ]),
            removePerson: async (personId: PersonId) => {
              await db.delete(schema.person).where(eq(schema.person.id, personId));
            },
            close,
          };
        },
      ] as const,
  ),
];

describe.each(harnesses)('[contract-tests] PastedAnswerRepository: %s', (_name, create) => {
  let harness: Harness;
  let repository: PastedAnswerRepository;
  beforeEach(async () => {
    harness = await create();
    ({ repository } = harness);
  });
  afterEach(() => harness.close());

  const SAME = { added: false, because: 'same-text' };
  const given = async (jobId: JobId = ONE, more: Partial<PastedAnswer> = {}) => {
    expect(await repository.add(ann, answer(jobId, more))).toEqual({ added: true });
    const taken = await repository.take(ann, jobId, 2);
    if (taken === undefined || taken === 'same-text') throw new Error('No text');
    return taken.mark;
  };

  it('[replies] gives a text out once, and has nothing of it after that', async () => {
    expect(await repository.add(ann, answer())).toEqual({ added: true });
    expect(await repository.refFor(ann, ONE)).toBe(REF);
    expect(await harness.stored()).toContain('passport');
    expect(await repository.take(ann, ONE, 2)).toEqual({
      text: TEXT,
      mark: expect.any(String) as string,
    });
    expect(await repository.take(ann, ONE, 2)).toBeUndefined();
    expect(await repository.refFor(ann, ONE)).toBeUndefined();
    expect(await harness.stored()).not.toContain('passport');
  });

  it('[isolation-rule-1] gives nothing of one person for another', async () => {
    await repository.add(ann, answer());
    expect(await repository.refFor(ben, ONE)).toBeUndefined();
    expect(await repository.take(ben, ONE, 0)).toBeUndefined();
    await repository.remove(ben, ONE);
    expect(await repository.refFor(ann, ONE)).toBe(REF);
    const mark = await given(TWO, { ref: OTHER });
    expect(await repository.listHandedOver(ben, [REF, OTHER])).toEqual([]);
    await repository.note(ben, mark, true);
    expect(await repository.listHandedOver(ann, [REF, OTHER])).toHaveLength(1);
    expect(await repository.add(ben, answer(THREE, { ref: OTHER }))).toEqual({ added: true });
  });

  it('takes nothing for a person who is not there', async () => {
    const no = { added: false, because: 'no-such-person' };
    expect(await repository.add(nobody, answer())).toEqual(no);
  });

  it('[replies] refuses the same words for the same request while they wait, and names their job', async () => {
    await repository.add(ann, answer());
    const again = answer(TWO, { text: `  ${TEXT.replaceAll(/\s/g, '\r\n ').toUpperCase()}\n` });
    expect(await repository.add(ann, again)).toEqual({ ...SAME, for: ONE });
    expect(await repository.add(ann, { ...again, ref: OTHER })).toEqual({ added: true });
    expect(await repository.add(ann, answer(THREE, { text: `${TEXT} Now.` }))).toEqual({
      added: true,
    });
  });

  it('[replies] refuses them for ever once the removal tool has recorded them', async () => {
    const mark = await given();
    await repository.note(ann, mark, true);
    expect(await repository.add(ann, answer(TWO))).toEqual(SAME);
    expect(await repository.listHandedOver(ann, [REF])).toEqual([]);
  });

  it('[replies] takes them again after it is known that the tool did not record them', async () => {
    const mark = await given();
    await repository.note(ann, mark, false);
    expect(await given(TWO)).toBe(mark);
  });

  it('[replies] never gives out a text whose fate is open, and deletes it', async () => {
    const mark = await given();
    expect(await repository.add(ann, answer(TWO))).toEqual({ added: true });
    expect(await repository.take(ann, TWO, 5)).toBe('same-text');
    expect(await repository.refFor(ann, TWO)).toBeUndefined();
    expect(await repository.listHandedOver(ann, [OTHER, REF])).toEqual([
      { mark, ref: REF, repliesBefore: 2 },
    ]);
    expect(await repository.listHandedOver(ann, [OTHER])).toEqual([]);
  });

  it('deletes the text of one job', async () => {
    await repository.add(ann, answer());
    await repository.add(ann, answer(TWO, { ref: OTHER }));
    await repository.remove(ann, ONE);
    expect(await repository.refFor(ann, ONE)).toBeUndefined();
    expect(await repository.refFor(ann, TWO)).toBe(OTHER);
  });

  it('deletes what has no job that will come, of everybody', async () => {
    const jobs = { done: 'done', failed: 'failed', queued: 'queued', running: 'running' } as const;
    for (const [id, state] of Object.entries(jobs)) {
      await harness.addJob(ann, asJobId(id), state);
      await repository.add(ann, answer(asJobId(id), { text: id }));
    }
    await repository.add(ben, answer(asJobId('without')));
    expect(await repository.removeLeft(BEFORE)).toBe(2);
    expect(await repository.removeLeft(BEFORE)).toBe(0);
    expect(await repository.refFor(ben, asJobId('without'))).toBe(REF);
    expect(await repository.removeLeft(LATER)).toBe(1);
    for (const id of ['queued', 'running']) {
      expect(await repository.refFor(ann, asJobId(id))).toBe(REF);
    }
  });

  it('[isolation-rule-2] has nothing left of a person who was deleted', async () => {
    await given();
    await repository.add(ann, answer(TWO, { ref: OTHER }));
    await harness.removePerson(ann);
    expect(await repository.refFor(ann, TWO)).toBeUndefined();
    expect(await repository.listHandedOver(ann, [REF])).toEqual([]);
    expect(await harness.stored()).not.toContain('passport');
  });
});

const listed = (more: Partial<ListedForm['form']> = {}): ListedForm => ({
  fingerprint: 'a'.repeat(64),
  form: {
    ...{ ref: REF, brokerName: 'Company 1', page: 'https://company-1.example.org/form' },
    ...{ enter: { name: 'Zoë', request_text: 'Please delete' }, asksFor: 'A name' },
    ...more,
  },
});

describe.each(harnesses)('[contract-tests] WaitingFormRepository: %s', (_name, create) => {
  let harness: Harness;
  let forms: WaitingFormRepository;
  beforeEach(async () => {
    harness = await create();
    ({ forms } = harness);
  });
  afterEach(() => harness.close());

  it('[action-cards] has the forms of the last list, by person and request', async () => {
    expect(await forms.save(ann, [listed(), listed({ ref: OTHER, page: '' })])).toBe(true);
    expect(await forms.find(ann, REF)).toStrictEqual(listed());
    expect(await forms.find(ben, REF)).toBeUndefined();
    expect(await forms.save(ann, [listed({ ref: OTHER, instructions: 'Scroll down' })])).toBe(true);
    expect(await forms.find(ann, REF)).toBeUndefined();
    expect((await forms.find(ann, OTHER))?.form.instructions).toBe('Scroll down');
    await forms.save(ann, []);
    expect(await forms.find(ann, OTHER)).toBeUndefined();
  });

  it('keeps nothing for a person who is not there, or is deleted', async () => {
    expect(await forms.save(nobody, [listed()])).toBe(false);
    await forms.save(ann, [listed()]);
    await harness.removePerson(ann);
    expect(await forms.find(ann, REF)).toBeUndefined();
  });
});

describe.each(databases)('[failure-contract] what is damaged, in %s', (name, open) => {
  let database: SqliteAppDatabase;
  beforeEach(async () => {
    database = await open();
    await seedPeople(database, PEOPLE);
  });
  afterEach(() => database.close());

  it.each(['"text"', '[]', '{}', '{"ref":"req-00000002"}'])(
    'shows no form from %s',
    async (form) => {
      const forms = createWaitingFormRepository(database);
      await forms.save(ann, [listed()]);
      const { schema } = database;
      const value = name === 'SQLite' ? sql`${form}` : sql`${form}::jsonb`;
      await database.db.update(schema.waitingForm).set({ form: value });
      expect(await forms.find(ann, REF)).toBeUndefined();
    },
  );

  it('shows no form whose page is no web address', async () => {
    const forms = createWaitingFormRepository(database);
    for (const page of ['javascript:alert(1)', 'http://company.example.org', 'x']) {
      await forms.save(ann, [listed({ page })]);
      expect(await forms.find(ann, REF)).toBeUndefined();
    }
  });

  it('gives out no text that is none, and deletes it', async () => {
    if (name !== 'SQLite') return;
    const repository = createPastedAnswerRepository(database);
    await repository.add(ann, answer());
    await database.db.update(database.schema.pastedReply).set({ text: sql`x'ff00'` });
    expect(await repository.take(ann, ONE, 0)).toBeUndefined();
    expect(await database.db.select().from(database.schema.pastedReply)).toEqual([]);
    expect(await repository.listHandedOver(ann, [REF])).toEqual([]);
  });
});
