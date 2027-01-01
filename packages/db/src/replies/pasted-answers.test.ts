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
import { createSendingRepository } from '../sendings/index.js';
import { APP } from '../test-support.js';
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
const [REF, OTHER] = [asRequestRef('req-00000001'), asRequestRef('req-00000002')];
const TEXT = 'We need a copy\nof your passport. 護照';
const [ONE, TWO, THREE] = [asJobId('job-1'), asJobId('job-2'), asJobId('job-3')];

const answer = (jobId: JobId = ONE, more: Partial<PastedAnswer> = {}): PastedAnswer => ({
  ...{ jobId, ref: REF, pastedBy: owner, pastedAt: AT, text: TEXT },
  ...more,
});

type Added =
  | { readonly added: true }
  | { readonly added: false; readonly because: string; readonly for?: JobId };

interface Harness {
  readonly repository: PastedAnswerRepository;
  /** With its job, as the app does it (`SendingRepository.act`). */
  readonly add: (personId: PersonId, answer: PastedAnswer) => Promise<Added>;
  readonly forms: WaitingFormRepository;
  /** What became of the job. Undefined for one that is not there any more. */
  readonly setJob: (personId: PersonId, jobId: JobId, state?: JobState) => Promise<void>;
  /** Everything that is stored of these tables, as one text. */
  readonly stored: () => Promise<string>;
  readonly removePerson: (personId: PersonId) => Promise<void>;
  readonly close: () => Promise<void>;
}
const addWith = (database: SqliteAppDatabase) => {
  const sendings = createSendingRepository(database, APP.clock);
  return async (personId: PersonId, given: PastedAnswer): Promise<Added> => {
    const { jobId: id, pastedAt: createdAt, pastedBy: requestedBy, ref, text } = given;
    const job = { id, requestedBy, createdAt };
    const result = await sendings.act(personId, { action: 'add-reply' }, job, { ref, text });
    if (result === 'queued') return { added: true };
    if (typeof result === 'string') return { added: false, because: result };
    const { for: first, result: because } = result;
    return { added: false, because, ...(first === undefined ? {} : { for: first }) };
  };
};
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
        add: async (personId, given) => {
          const result = await repository.add(personId, given);
          if (result.added) states.set(`${personId} ${given.jobId}`, 'queued');
          return result;
        },
        setJob: (personId, jobId, state) => {
          if (state === undefined) states.delete(`${personId} ${jobId}`);
          else states.set(`${personId} ${jobId}`, state);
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
            add: addWith(database),
            setJob: async (_person: PersonId, id: JobId, state?: JobState) => {
              const its = eq(schema.job.id, id);
              if (state === undefined) await db.delete(schema.job).where(its);
              else await db.update(schema.job).set({ state }).where(its);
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
    expect(await harness.add(ann, answer(jobId, more))).toEqual({ added: true });
    const taken = await repository.take(ann, jobId, 2);
    if (taken === undefined || taken === 'same-text') throw new Error('No text');
    return taken.mark;
  };

  it('[replies] gives a text out once, and has nothing of it after that', async () => {
    expect(await harness.add(ann, answer())).toEqual({ added: true });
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
    await harness.add(ann, answer());
    expect(await repository.refFor(ben, ONE)).toBeUndefined();
    expect(await repository.take(ben, ONE, 0)).toBeUndefined();
    await repository.remove(ben, ONE);
    expect(await repository.refFor(ann, ONE)).toBe(REF);
    const mark = await given(TWO, { ref: OTHER });
    expect(await repository.listHandedOver(ben, [REF, OTHER])).toEqual([]);
    await repository.note(ben, mark, true);
    expect(await repository.listHandedOver(ann, [REF, OTHER])).toHaveLength(1);
    expect(await harness.add(ben, answer(THREE, { ref: OTHER }))).toEqual({ added: true });
  });

  it('takes nothing for a person who is not there', async () => {
    const no = { added: false, because: 'no-such-person' };
    expect(await harness.add(nobody, answer())).toEqual(no);
  });

  it('[replies] refuses the same words for the same request while they wait, and names their job', async () => {
    await harness.add(ann, answer());
    const again = answer(TWO, { text: `  ${TEXT.replaceAll(/\s/g, '\r\n ').toUpperCase()}\n` });
    expect(await harness.add(ann, again)).toEqual({ ...SAME, for: ONE });
    expect(await harness.add(ann, { ...again, ref: OTHER })).toEqual({ added: true });
    expect(await harness.add(ann, answer(THREE, { text: `${TEXT} Now.` }))).toEqual({
      added: true,
    });
  });

  it('[replies] refuses them for ever once the removal tool has recorded them', async () => {
    const mark = await given();
    await repository.note(ann, mark, true);
    expect(await harness.add(ann, answer(TWO))).toEqual(SAME);
    expect(await repository.listHandedOver(ann, [REF])).toEqual([]);
    // What one person was told says nothing about another one, nor about another request.
    expect(await harness.add(ben, answer(THREE))).toEqual({ added: true });
    expect(await harness.add(ann, answer(asJobId('job-4'), { ref: OTHER }))).toEqual({
      added: true,
    });
  });

  it('[replies] takes them again after it is known that the tool did not record them', async () => {
    const mark = await given();
    await repository.note(ann, mark, false);
    expect(await given(TWO)).toBe(mark);
  });

  it('[replies] never gives out a text whose fate is open, and deletes it', async () => {
    const mark = await given();
    expect(await harness.add(ann, answer(TWO))).toEqual({ added: true });
    expect(await repository.take(ann, TWO, 5)).toBe('same-text');
    expect(await repository.refFor(ann, TWO)).toBeUndefined();
    expect(await repository.listHandedOver(ann, [OTHER, REF])).toEqual([
      { mark, ref: REF, repliesBefore: 2 },
    ]);
    expect(await repository.listHandedOver(ann, [OTHER])).toEqual([]);
  });

  it('deletes the text of one job', async () => {
    await harness.add(ann, answer());
    await harness.add(ann, answer(TWO, { ref: OTHER }));
    await repository.remove(ann, ONE);
    expect(await repository.refFor(ann, ONE)).toBeUndefined();
    expect(await repository.refFor(ann, TWO)).toBe(OTHER);
  });

  it('deletes what has no job that will come, of everybody', async () => {
    const jobs = { done: 'done', failed: 'failed', queued: 'queued', running: 'running' } as const;
    for (const [id, state] of Object.entries(jobs)) {
      await harness.add(ann, answer(asJobId(id), { text: id }));
      await harness.setJob(ann, asJobId(id), state);
    }
    await harness.add(ben, answer(asJobId('without')));
    expect(await repository.removeLeft()).toBe(2);
    await harness.setJob(ben, asJobId('without'));
    expect(await repository.removeLeft()).toBe(1);
    expect(await repository.refFor(ben, asJobId('without'))).toBeUndefined();
    expect(await repository.removeLeft()).toBe(0);
    for (const id of ['queued', 'running']) {
      expect(await repository.refFor(ann, asJobId(id))).toBe(REF);
    }
  });

  it.each([undefined, 'failed'] as const)(
    '[replies] does not take the text of a job that is %s for one that the app has',
    async (state) => {
      await harness.add(ann, answer());
      await harness.setJob(ann, ONE, state);
      expect(await harness.add(ann, answer(TWO))).toEqual({ added: true });
      expect(await repository.refFor(ann, TWO)).toBe(REF);
    },
  );

  it('[isolation-rule-2] has nothing left of a person who was deleted', async () => {
    await given();
    await harness.add(ann, answer(TWO, { ref: OTHER }));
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
    await addWith(database)(ann, answer());
    await database.db.update(database.schema.pastedReply).set({ text: sql`x'ff00'` });
    expect(await repository.take(ann, ONE, 0)).toBeUndefined();
    expect(await database.db.select().from(database.schema.pastedReply)).toEqual([]);
    expect(await repository.listHandedOver(ann, [REF])).toEqual([]);
  });
});
