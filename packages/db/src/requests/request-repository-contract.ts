import {
  EventError,
  UnreadableRequestError,
  asAccountId,
  asAuditEntryId,
  asJobId,
  asPersonId,
  asRequestRef,
} from '@unlisted/core';
import type {
  AccountId,
  KeptBackReason,
  KeptLetter,
  KnownRequest,
  News,
  PersonId,
  RecordMark,
  RequestChanges,
  RequestRef,
  RequestRepository,
  StoredMark,
  StoredRequests,
  WaitingLetter,
} from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation. */
export interface RequestRepositoryHarness {
  readonly repository: RequestRepository;
  removePerson(personId: PersonId): Promise<void>;
  /**
   * Puts a value where it does not belong: in `reminder` of the request, in its checksum, or in `kind` of
   * the letter.
   */
  damage(
    personId: PersonId,
    what: 'request' | 'checksum' | 'waiting' | 'sent',
    ref: RequestRef,
  ): Promise<void>;
  /** Puts something in place of the person's mark that is none. */
  damageMark(personId: PersonId): Promise<void>;
  /** The entries about this person in the audit trail. */
  auditIds(personId: PersonId): Promise<readonly string[]>;
  /** Puts something in place of what happened that is none. */
  damageNews(id: number): Promise<void>;
  /** As a decision of somebody saves it. */
  /** Also with a reason that this version does not know, as a later one saves it. */
  keepBack(
    personId: PersonId,
    ref: RequestRef,
    reason: KeptBackReason | 'of-a-later-version',
    since: Date,
  ): Promise<void>;
  /** Each request and reason that is stored, in their order. */
  keptBackRows(personId: PersonId): Promise<readonly string[]>;
  /** Puts something in place of this part of what keeps a reminder back. */
  damageKeptBack(
    personId: PersonId,
    ref: RequestRef,
    what: 'reference' | 'checksum' | 'reason',
  ): Promise<void>;
  close(): Promise<void>;
}
type Audited = NonNullable<Parameters<RequestRepository['replaceMark']>[3]>;

const owner = asAccountId('account-owner');
export const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
export const ben = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
const nobody = asPersonId('b52e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');

/** What the suite uses. A harness with real foreign keys creates these first. */
export const CONTRACT_PEOPLE: readonly (readonly [PersonId, AccountId])[] = [
  [ann, owner],
  [ben, owner],
];

export const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 29, 1, minute, 2, 345));
const ref = asRequestRef;

/** A request with nothing that can be left out. */
export const request = (name: string, more: Partial<KnownRequest> = {}): KnownRequest => ({
  ref: ref(name),
  brokerKey: `broker-${name}`,
  brokerName: `Broker ${name}`,
  ownPhoneCompany: false,
  state: 'draft',
  via: 'email',
  answer: 'not_sent',
  reminder: 'none',
  sendRefused: false,
  byHandOnly: false,
  log: [],
  ...more,
});

/** A request with everything there can be. */
const whole = (name: string): KnownRequest =>
  request(name, {
    ownPhoneCompany: true,
    state: 'answered',
    via: 'form',
    law: 'uk_gdpr',
    sentAt: at(1),
    dueAt: at(2),
    reminderAfterDays: 30,
    answer: 'set_aside',
    reminder: 'no_further',
    remindedAt: at(3),
    noticeDueAt: at(4),
    sendRefused: true,
    byHandOnly: true,
    noLongerHandled: 'off-the-list',
    lastEvent: 'the newest line\nwith "quotes", ünïcode 😀',
    log: ['the oldest line', 'the newest line\nwith "quotes", ünïcode 😀'],
    lastLetterId: '<10@example.org>',
    theirRef: 'CASE-1',
    bouncedTo: 'old@broker.example.org',
    formText: 'Please delete my data.\n',
    details: {
      now: {
        name: 'print 1',
        addresses: 'print 2',
        where: 'print 3',
        place: 'print 4',
        letter: 'print 12',
        law: 'print 11',
      },
      texts: [
        { what: 'letter', text: 'print 5' },
        { what: 'form', text: 'print 6', with: { name: 'print 7' } },
        {
          ...{ what: 'follow-up', followUp: 'answer-wants_id', text: 'print 8' },
          ...{ with: { name: 'print 1' }, isCertain: false, continues: 'print 13' },
        },
      ],
      subject: { text: 'print 13', with: { name: 'print 7' } },
      setAside: { line: 1, what: 'reminder', at: at(6) },
    },
    notSent: {
      line: 1,
      at: at(5),
      letter: {
        to: 'new@broker.example.org',
        subject: 'Größe 😀',
        text: 'Dear broker,\n\nplease.\n',
      },
    },
  });

export const letter = (name: string, more: Partial<WaitingLetter> = {}): WaitingLetter => ({
  ref: ref(name),
  kind: 'first-letter',
  brokerName: `Broker ${name}`,
  to: 'privacy@broker.example.org',
  subject: 'Privacy request',
  text: 'Dear broker,\n\nplease delete my data. Größe 😀\n',
  byHandOnly: false,
  ...more,
});

/** A letter that went, with nothing that can be left out. */
export const went = (name: string, more: Partial<KeptLetter> = {}): KeptLetter => ({
  ref: ref(name),
  kind: 'first-letter',
  brokerName: `Broker ${name}`,
  text: 'Dear broker, please delete my data.',
  ...more,
});

export const changes = (more: Partial<RequestChanges> = {}): RequestChanges => ({
  readAt: at(10),
  readFrom: 'record-1',
  changed: [],
  removed: [],
  waiting: undefined,
  sent: [],
  ...more,
});

/** What is stored for somebody who is there. */
export async function storedOf(
  repository: RequestRepository,
  personId: PersonId,
): Promise<StoredRequests> {
  const stored = await repository.load(personId);
  if (stored === undefined) throw new Error('Expected a person');
  return stored;
}

const NO_MARK: RecordMark = { kind: 'none' };
const FIRST = asJobId('4f0c2a7e-6b1d-4d52-9a83-1e5b7c9d0f21');

/** The behaviour every `RequestRepository` must have, whether a fake or a real database. */
export function describeRequestRepositoryContract(
  implementation: string,
  create: () => Promise<RequestRepositoryHarness>,
): void {
  describe(`[contract-tests] RequestRepository: ${implementation}`, () => {
    let harness: RequestRepositoryHarness;
    let repository: RequestRepository;
    beforeEach(async () => {
      harness = await create();
      ({ repository } = harness);
    });
    afterEach(() => harness.close());

    /** Saves to what is stored now, as nobody else does in between. */
    async function save(personId: PersonId, more: Partial<RequestChanges>): Promise<void> {
      const { version } = await storedOf(repository, personId);
      expect(await repository.save(personId, version, changes(more))).toBe(true);
    }

    describe('[read-model] stored requests', () => {
      it('has nothing before anything was saved', async () => {
        const nothing = { readAt: undefined, requests: [] };
        expect(await repository.list(ann)).toEqual({ ...nothing, waiting: [], damaged: [] });
        expect(await repository.find(ann, ref('alpha'))).toBeUndefined();
        expect(await repository.listWaiting(ann)).toEqual([]);
        expect(await storedOf(repository, ann)).toEqual({
          ...nothing,
          readFrom: undefined,
          version: '',
          lettersVersion: '',
          mark: NO_MARK,
          waiting: [],
          sent: [],
          damaged: { record: [], requests: [], waiting: [], sent: [] },
        });
      });

      it('gives back exactly what was saved, with everything and with as little as there can be', async () => {
        const waiting = [
          letter('bravo', { followUp: 'answer-wants_id', kind: 'answer', byHandOnly: true }),
          letter('alpha'),
          letter('bravo', { followUp: 'final-notice', kind: 'final-notice' }),
        ];
        const sent = [
          went('bravo', {
            followUp: 'reminder',
            kind: 'reminder',
            to: 'privacy@broker.example.org',
            subject: '',
            sentAt: at(5),
          }),
          went('alpha'),
        ];
        const changed = [whole('bravo'), request('alpha')];
        await save(ann, { changed, waiting, sent });

        const requests = [request('alpha'), whole('bravo')];
        // `toStrictEqual`: what was left out is left out here too, and not there without a value.
        expect(await storedOf(repository, ann)).toStrictEqual({
          version: expect.stringMatching(/./) as string,
          lettersVersion: expect.stringMatching(/./) as string,
          readAt: at(10),
          readFrom: 'record-1',
          mark: NO_MARK,
          requests,
          waiting,
          sent,
          damaged: { record: [], requests: [], waiting: [], sent: [] },
        });
        expect(await repository.list(ann)).toStrictEqual({
          readAt: at(10),
          requests: requests.map(
            ({
              log: _1,
              lastLetterId: _2,
              theirRef: _3,
              bouncedTo: _4,
              formText: _5,
              notSent: _6,
              ...summary
            }) => summary,
          ),
          waiting: waiting.map(
            ({ to: _1, subject: _2, text: _3, brokerName: _4, ...note }) => note,
          ),
          damaged: [],
        });
        expect(await repository.listWaiting(ann)).toStrictEqual(waiting);
        expect(await repository.find(ann, ref('bravo'))).toStrictEqual({
          request: whole('bravo'),
          waiting: [waiting[0], waiting[2]],
          sent: [sent[0]],
          damaged: [],
        });
        expect(await repository.find(ann, ref('alpha'))).toStrictEqual({
          request: request('alpha'),
          waiting: [waiting[1]],
          sent: [sent[1]],
          damaged: [],
        });
        expect(await repository.find(ann, ref('charlie'))).toBeUndefined();
      });

      it('changes only what is named, and all of it', async () => {
        const waiting = [letter('alpha'), letter('charlie')];
        await save(ann, {
          changed: [whole('alpha'), whole('bravo'), request('charlie')],
          waiting,
          sent: [went('alpha')],
        });
        await save(ann, { readAt: at(11) });
        expect(await storedOf(repository, ann)).toMatchObject({
          readAt: at(11),
          requests: [whole('alpha'), whole('bravo'), request('charlie')],
          waiting,
          sent: [went('alpha')],
        });

        const changed = [request('delta'), request('bravo')];
        await save(ann, { changed, removed: [ref('charlie')], waiting: [], sent: [went('delta')] });
        expect(await storedOf(repository, ann)).toMatchObject({
          // Nothing is left of what `bravo` had before.
          requests: [whole('alpha'), request('bravo'), request('delta')],
          waiting: [],
          sent: [went('alpha'), went('delta')],
        });
        expect((await repository.find(ann, ref('bravo')))?.request).toStrictEqual(request('bravo'));

        await save(ann, { changed: [request('echo')], removed: 'all' });
        expect(await storedOf(repository, ann)).toMatchObject({
          requests: [request('echo')],
          sent: [went('alpha'), went('delta')],
        });
      });

      it('saves nothing to what has changed since it was loaded', async () => {
        await save(ann, { changed: [request('alpha')] });
        const loaded = await storedOf(repository, ann);
        await save(ann, { readAt: at(11) });
        const newer = await storedOf(repository, ann);
        expect(newer.version).not.toBe(loaded.version);
        const late = changes({ removed: 'all', waiting: [letter('alpha')], sent: [went('alpha')] });
        expect(await repository.save(ann, loaded.version, late)).toBe(false);
        expect(await repository.save(ann, '', late)).toBe(false);
        expect(await storedOf(repository, ann)).toStrictEqual(newer);
        expect(await repository.addSent(ann, [])).toBe(true);
        expect((await storedOf(repository, ann)).version).not.toBe(newer.version);
      });

      it('keeps letters that just went behind those that are there', async () => {
        expect(await repository.addSent(ann, [went('alpha', { text: '1' })])).toBe(true);
        expect(await storedOf(repository, ann)).toMatchObject({ readAt: undefined, requests: [] });
        await save(ann, { sent: [went('alpha', { text: '2' }), went('bravo', { text: '3' })] });
        await repository.addSent(ann, [went('alpha', { text: '4' }), went('alpha', { text: '5' })]);
        expect((await storedOf(repository, ann)).sent.map(({ text }) => text)).toEqual([
          '1',
          '2',
          '3',
          '4',
          '5',
        ]);
        expect(await storedOf(repository, ann)).toMatchObject({ readAt: at(10) });
      });

      it('saves nothing for somebody who is not there', async () => {
        expect(await repository.save(nobody, '', changes({ changed: [request('alpha')] }))).toBe(
          false,
        );
        expect(await repository.addSent(nobody, [went('alpha')])).toBe(false);
        expect(await repository.load(nobody)).toBeUndefined();
        expect(await repository.list(nobody)).toMatchObject({ readAt: undefined, requests: [] });
      });

      it('takes more requests and letters at once than anybody has', async () => {
        const names = Array.from(
          { length: 2_500 },
          (_, index) => `r${String(index).padStart(5, '0')}`,
        );
        const all = {
          changed: names.map((name) => whole(name)),
          waiting: names.map((name) => letter(name)),
          sent: names.map((name) => went(name)),
        };
        await save(ann, all);
        expect(await storedOf(repository, ann)).toMatchObject({
          requests: all.changed,
          waiting: all.waiting,
          sent: all.sent,
        });
        await save(ann, { removed: names.slice(1).map(ref), waiting: [] });
        expect((await repository.list(ann)).requests).toHaveLength(1);
      }, 60_000);
    });

    describe('[status-mapping] requests that the removal tool has no checked way for', () => {
      const [alpha, bravo] = [ref('alpha'), ref('bravo')];
      const flagged = async (personId = ann) =>
        (await repository.list(personId)).requests.flatMap((each) =>
          each.notCovered === true ? [each.ref] : [],
        );

      it('are marked wherever requests are read, until others are saved in their place', async () => {
        await save(ann, { changed: [request('alpha'), request('bravo')], waiting: [] });
        expect(await flagged()).toEqual([]);
        expect(await storedOf(repository, ann)).not.toHaveProperty('notCovered');

        expect(await repository.saveNotCovered(ann, [bravo])).toBe(true);
        expect(await flagged()).toEqual([bravo]);
        expect((await repository.find(ann, bravo))?.request).toStrictEqual({
          ...request('bravo'),
          notCovered: true,
        });
        expect((await repository.find(ann, alpha))?.request).toStrictEqual(request('alpha'));
        // Beside the requests, so that a rebuild sees no change in them.
        const stored = await storedOf(repository, ann);
        expect(stored.notCovered).toEqual(new Set([bravo]));
        expect(stored.requests).toStrictEqual([request('alpha'), request('bravo')]);

        await repository.saveNotCovered(ann, [alpha]);
        expect(await flagged()).toEqual([alpha]);
        await repository.saveNotCovered(ann, []);
        expect(await flagged()).toEqual([]);
      });

      it('stay so when the list is read again, and change no version of it', async () => {
        await save(ann, { changed: [request('alpha')], waiting: [letter('alpha')] });
        const before = await storedOf(repository, ann);
        await repository.saveNotCovered(ann, [alpha]);
        const { lettersVersion, version } = await storedOf(repository, ann);
        expect({ lettersVersion, version }).toEqual({
          lettersVersion: before.lettersVersion,
          version: before.version,
        });
        await save(ann, { removed: 'all', changed: [request('alpha'), request('bravo')] });
        expect(await flagged()).toEqual([alpha]);
      });

      it('are those of one person, and go with them', async () => {
        for (const person of [ann, ben]) {
          await save(person, { changed: [request('alpha')] });
          await repository.saveNotCovered(person, [alpha]);
        }
        await repository.saveNotCovered(ann, []);
        expect(await flagged(ben)).toEqual([alpha]);
        await harness.removePerson(ben);
        expect(await flagged(ben)).toEqual([]);
        expect(await repository.saveNotCovered(nobody, [alpha])).toBe(false);
      });

      it('can be as many as anybody has', async () => {
        const names = Array.from({ length: 1_200 }, (_, index) => ref(`r${String(index)}`));
        expect(await repository.saveNotCovered(ann, names)).toBe(true);
        expect((await storedOf(repository, ann)).notCovered?.size).toBe(1_200);
      });
    });

    describe('[read-model] stored requests that are damaged', () => {
      beforeEach(async () => {
        await save(ann, {
          changed: [request('alpha'), request('bravo')],
          waiting: [letter('alpha'), letter('bravo')],
          sent: [went('alpha'), went('alpha', { text: 'again' }), went('bravo')],
        });
      });
      const broken = { ref: ref('alpha'), place: 'request_view.reminder' };
      const brokenLetter = { ref: ref('alpha'), place: 'letter.kind' };

      it('do not hide the others, and are there again once they were written anew', async () => {
        await harness.damage(ann, 'request', ref('alpha'));
        expect(await repository.list(ann)).toMatchObject({
          readAt: at(10),
          requests: [{ ref: ref('bravo') }],
          damaged: [broken],
        });
        const error = await repository.find(ann, ref('alpha')).catch((thrown: unknown) => thrown);
        expect(error).toBeInstanceOf(UnreadableRequestError);
        expect(error).toMatchObject({ personId: ann, damage: broken });
        expect(await repository.find(ann, ref('bravo'))).toMatchObject({
          request: request('bravo'),
        });
        expect(await repository.listWaiting(ann)).toHaveLength(2);
        expect(await storedOf(repository, ann)).toMatchObject({
          requests: [request('bravo')],
          damaged: { requests: [{ ...broken, went: false, saved: {} }], waiting: [], sent: [] },
        });

        await save(ann, { changed: [request('alpha'), request('bravo')], removed: 'all' });
        expect(await repository.list(ann)).toMatchObject({ requests: [{}, {}], damaged: [] });
      });

      it('tell a rebuild whether a letter went for them, when, and their history', async () => {
        const saved = { sentAt: at(1), log: ['a line'] };
        await save(ann, { changed: [request('alpha', saved), request('bravo', { log: ['b'] })] });
        await harness.damage(ann, 'request', ref('alpha'));
        await harness.damage(ann, 'request', ref('bravo'));
        expect((await storedOf(repository, ann)).damaged.requests).toStrictEqual([
          { ...broken, went: true, saved },
          { ...broken, ref: ref('bravo'), went: false, saved: { log: ['b'] } },
        ]);
      });

      it('tell a rebuild less when these values may be what is damaged', async () => {
        await save(ann, { changed: [request('alpha', { sentAt: at(1) })] });
        await harness.damage(ann, 'checksum', ref('alpha'));
        const place = 'request_view.checksum';
        expect(await storedOf(repository, ann)).toMatchObject({ requests: [request('bravo')] });
        expect((await storedOf(repository, ann)).damaged.requests).toStrictEqual([
          { ref: ref('alpha'), place, went: true },
        ]);
      });

      it('fail a list of waiting letters that would lack one', async () => {
        await harness.damage(ann, 'waiting', ref('alpha'));
        await expect(repository.listWaiting(ann)).rejects.toMatchObject({ damage: brokenLetter });
        // A list of requests only says what waits, so there the others count.
        expect(await repository.list(ann)).toMatchObject({
          requests: [{}, {}],
          waiting: [{ ref: ref('bravo') }],
          damaged: [],
        });
        expect(await repository.find(ann, ref('alpha'))).toMatchObject({
          waiting: [],
          sent: [{}, {}],
          damaged: [brokenLetter],
        });
        expect(await storedOf(repository, ann)).toMatchObject({
          waiting: [letter('bravo')],
          damaged: { requests: [], waiting: [brokenLetter], sent: [] },
        });
        await save(ann, { waiting: [letter('alpha')] });
        expect(await repository.listWaiting(ann)).toEqual([letter('alpha')]);
      });

      it('show that a letter went, in its place', async () => {
        await harness.damage(ann, 'sent', ref('alpha'));
        const { sent, damaged } = (await repository.find(ann, ref('alpha'))) ?? {};
        expect(sent).toEqual(['unreadable', 'unreadable']);
        expect(damaged).toEqual([brokenLetter, brokenLetter]);
        await save(ann, { sent: [went('alpha', { text: 'new' })] });
        expect((await repository.find(ann, ref('alpha')))?.sent).toEqual([
          'unreadable',
          'unreadable',
          went('alpha', { text: 'new' }),
        ]);
        expect(await storedOf(repository, ann)).toMatchObject({
          sent: [went('bravo'), went('alpha', { text: 'new' })],
          damaged: { requests: [], waiting: [], sent: [brokenLetter, brokenLetter] },
        });
      });
    });

    describe('[isolation-rule-7] the mark of the record that the last job left', () => {
      const left = (fingerprint: string): RecordMark => ({ kind: 'left', fingerprint });
      const job: RecordMark = { kind: 'job', jobId: FIRST };
      const markOf = async (personId = ann) => (await storedOf(repository, personId)).mark;

      it('is replaced only by somebody who knows what is there', async () => {
        const marks: readonly RecordMark[] = [
          job,
          left('0a1b'),
          { ...job, before: '0a1b' },
          left('2c3d'),
          NO_MARK,
          left('4e:5f'),
          { ...job, before: '4e:5f' },
        ];
        let was = NO_MARK;
        for (const now of marks) {
          const others: readonly StoredMark[] = [...marks, left('other'), { kind: 'damaged' }];
          for (const other of others) {
            if (JSON.stringify(other) === JSON.stringify(was)) continue;
            expect(await repository.replaceMark(ann, other, left('wrong'))).toBe(false);
          }
          expect(await markOf()).toStrictEqual(was);
          expect(await repository.replaceMark(ann, was, now)).toBe(true);
          expect(await markOf()).toStrictEqual(now);
          was = now;
        }
      });

      it('and what is known of the requests do not change each other', async () => {
        await repository.replaceMark(ann, NO_MARK, job);
        expect(await storedOf(repository, ann)).toMatchObject({ readAt: undefined, requests: [] });
        await save(ann, { changed: [request('alpha')], waiting: [letter('alpha')] });
        await repository.addSent(ann, [went('alpha')]);
        const { mark, ...rest } = await storedOf(repository, ann);
        expect(mark).toStrictEqual(job);
        expect(await repository.replaceMark(ann, job, left('0a1b'))).toBe(true);
        expect(await storedOf(repository, ann)).toStrictEqual({ ...rest, mark: left('0a1b') });
        // So a save that began before the mark was changed still counts.
        expect(await repository.save(ann, rest.version, changes())).toBe(true);
        expect(await markOf()).toStrictEqual(left('0a1b'));
      });

      it('is damaged when it is none, and can then be replaced', async () => {
        await repository.replaceMark(ann, NO_MARK, left('0a1b'));
        await save(ann, { changed: [request('alpha')] });
        await harness.damageMark(ann);
        expect(await storedOf(repository, ann)).toMatchObject({
          readAt: at(10),
          mark: { kind: 'damaged' },
          requests: [{}],
          damaged: { record: [] },
        });
        expect(await repository.replaceMark(ann, left('0a1b'), left('2c3d'))).toBe(false);
        expect(await repository.replaceMark(ann, { kind: 'damaged' }, left('2c3d'))).toBe(true);
        expect(await markOf()).toStrictEqual(left('2c3d'));
      });

      it('is replaced in one step with an entry for the audit trail', async () => {
        const entry = (id: string, action = 'used-what-is-there'): Audited => ({
          entry: {
            id: asAuditEntryId(id),
            personId: ann,
            action,
            details: { problem: 'older' },
          } as Audited['entry'],
          at: at(20),
        });
        const [first, second] = [
          'a1b2c3d4-0000-4000-8000-000000000001',
          'a1b2c3d4-0000-4000-8000-000000000002',
        ] as const;
        expect(await repository.replaceMark(ann, NO_MARK, left('0a1b'), entry(first))).toBe(true);
        expect(await harness.auditIds(ann)).toEqual([first]);
        // Nothing is changed, so nothing is written down.
        expect(await repository.replaceMark(ann, NO_MARK, left('2c3d'), entry(second))).toBe(false);
        // Nothing can be written down, so nothing is changed.
        const wrong = repository.replaceMark(ann, left('0a1b'), left('2c3d'), entry(second, 'x'));
        await expect(wrong).rejects.toThrow();
        expect(await harness.auditIds(ann)).toEqual([first]);
        expect(await markOf()).toStrictEqual(left('0a1b'));
      });

      it('belongs to one person, and goes with them', async () => {
        await repository.replaceMark(ben, NO_MARK, left('of-ben'));
        await repository.replaceMark(ann, NO_MARK, job);
        expect(await markOf(ben)).toStrictEqual(left('of-ben'));
        expect(await repository.replaceMark(nobody, NO_MARK, job)).toBe(false);
        await harness.removePerson(ann);
        expect(await repository.replaceMark(ann, job, left('0a1b'))).toBe(false);
        expect(await repository.load(ann)).toBeUndefined();
        expect(await markOf(ben)).toStrictEqual(left('of-ben'));
      });
    });

    describe('[events] news that nobody was told yet', () => {
      const eventRef = ref('req-0000000a');
      const happened: News['happened'] = [
        { kind: 'letters_ready', payload: { firstLetters: [eventRef] } },
        { kind: 'credentials_failed', payload: {} },
      ];
      const news: News = { jobId: FIRST, startedAt: at(1), happened };
      const personal = {
        jobId: FIRST,
        happened: [{ kind: 'reply_received', payload: { requests: [ref('someone@example.org')] } }],
      } satisfies News;

      it('is saved together with the changes that it tells of, or not at all', async () => {
        await save(ann, { changed: [request('alpha')], news });
        const [first] = await repository.listNews();
        expect(first).toStrictEqual({ id: first?.id, personId: ann, news });
        expect(await repository.save(ann, '', changes({ news }))).toBe(false);
        expect(await repository.save(nobody, '', changes({ news }))).toBe(false);

        const { version } = await storedOf(repository, ann);
        const refused = repository.save(ann, version, changes({ removed: 'all', news: personal }));
        await expect(refused).rejects.toBeInstanceOf(EventError);
        expect(await repository.listNews()).toStrictEqual([first]);
        expect(await storedOf(repository, ann)).toMatchObject({ version, requests: [{}] });
      });

      it('is told of one person or of everybody, oldest first, until it is removed', async () => {
        const later: News = { jobId: asJobId('later'), happened: happened.slice(1) };
        expect(await repository.addNews(ann, news)).toBe(true);
        expect(await repository.addNews(ben, news)).toBe(true);
        expect(await repository.addNews(ann, later)).toBe(true);
        expect(await repository.addNews(nobody, news)).toBe(false);
        await expect(repository.addNews(ann, personal)).rejects.toBeInstanceOf(EventError);

        const all = await repository.listNews();
        expect(all.map(({ personId, news: its }) => [personId, its])).toStrictEqual([
          [ann, news],
          [ben, news],
          [ann, later],
        ]);
        const ofAnn = await repository.listNews(ann);
        expect(ofAnn).toStrictEqual([all[0], all[2]]);
        expect(await repository.listNews(nobody)).toEqual([]);
        // It says nothing of the requests.
        expect(await storedOf(repository, ann)).toMatchObject({ version: '', readAt: undefined });

        await repository.removeNews(ofAnn.map(({ id }) => id));
        await repository.removeNews(ofAnn.map(({ id }) => id));
        await repository.removeNews([]);
        expect(await repository.listNews()).toStrictEqual([all[1]]);
        // A removal that comes late never takes away another one.
        await repository.addNews(ann, news);
        const [added] = await repository.listNews(ann);
        expect(all.map(({ id }) => id)).not.toContain(added?.id);
        await repository.removeNews([added?.id ?? 0]);
        await harness.removePerson(ben);
        expect(await repository.listNews()).toEqual([]);
      });

      it('does not hide the others when it is damaged', async () => {
        await repository.addNews(ann, news);
        await repository.addNews(ben, news);
        const [first, second] = await repository.listNews();
        await harness.damageNews(first?.id ?? 0);
        expect(await repository.listNews()).toStrictEqual([
          { id: first?.id, personId: ann, news: undefined },
          second,
        ]);
      });
    });

    describe('[job-cycle] people whose list is behind their record', () => {
      const left = (fingerprint: string): RecordMark => ({ kind: 'left', fingerprint });

      it('are those whose last job left another record than the list was read from', async () => {
        await repository.replaceMark(ben, NO_MARK, left('record-1'));
        await repository.replaceMark(ann, NO_MARK, left('record-1'));
        expect(await repository.listBehind()).toEqual([ann, ben]);
        await save(ann, {});
        expect(await repository.listBehind()).toEqual([ben]);
        await repository.replaceMark(ann, left('record-1'), left('record-2'));
        expect(await repository.listBehind()).toEqual([ann, ben]);
        await save(ann, { readFrom: 'record-2' });
        await save(ben, { readFrom: undefined });
        expect(await repository.listBehind()).toEqual([ben]);
      });

      it('are none whose job is at work, whose mark is damaged, or who have no record', async () => {
        const job: RecordMark = { kind: 'job', jobId: FIRST, before: 'record-9' };
        await save(ann, { readFrom: undefined });
        expect(await repository.listBehind()).toEqual([]);
        await repository.replaceMark(ann, NO_MARK, job);
        await repository.replaceMark(ben, NO_MARK, left('record-1'));
        await harness.damageMark(ben);
        expect(await repository.listBehind()).toEqual([]);
      });
    });

    describe('[review-approve] a letter of which nobody knew whether it went', () => {
      it('is there when one has an address and no time, for its person alone', async () => {
        const letter = went('alpha', { to: 'privacy@alpha.example.org' });
        const any = () => Promise.all([ann, ben].map((each) => repository.isAnyWithoutTime(each)));
        await repository.addSent(ann, [{ ...letter, sentAt: at(3) }, went('alpha')]);
        expect(await any()).toEqual([false, false]);
        await repository.addSent(ann, [letter]);
        expect(await any()).toEqual([true, false]);
      });
    });

    describe('[dashboard] complaints that somebody put away', () => {
      it('are kept with what each was about, until they are brought back', async () => {
        expect(await repository.listPutAway(ann)).toEqual(new Map());
        expect(await repository.putAway(ann, ref('alpha'), 'the first')).toBe(true);
        expect(await repository.putAway(ann, ref('bravo'), 'another')).toBe(true);
        expect(await repository.putAway(ann, ref('alpha'), 'the second')).toBe(true);
        expect(await repository.listPutAway(ann)).toEqual(
          new Map([
            [ref('alpha'), 'the second'],
            [ref('bravo'), 'another'],
          ]),
        );
        await repository.bringBack(ann, ref('alpha'));
        await repository.bringBack(ann, ref('alpha'));
        expect(await repository.listPutAway(ann)).toEqual(new Map([[ref('bravo'), 'another']]));
      });

      it('stay when the list of requests is written anew, and change nothing in it', async () => {
        await save(ann, { changed: [request('alpha')] });
        const before = await storedOf(repository, ann);
        await repository.putAway(ann, ref('alpha'), 'the first');
        expect(await storedOf(repository, ann)).toStrictEqual(before);
        await save(ann, { removed: 'all', changed: [request('alpha')] });
        expect(await repository.listPutAway(ann)).toEqual(new Map([[ref('alpha'), 'the first']]));
      });

      it('[isolation-rule-1] belong to one person, and go with them', async () => {
        expect(await repository.putAway(nobody, ref('alpha'), 'the first')).toBe(false);
        expect(await repository.listPutAway(nobody)).toEqual(new Map());
        await repository.putAway(ann, ref('alpha'), 'of Ann');
        await repository.putAway(ben, ref('alpha'), 'of Ben');
        await repository.bringBack(ben, ref('bravo'));
        await repository.bringBack(ann, ref('alpha'));
        expect(await repository.listPutAway(ben)).toEqual(new Map([[ref('alpha'), 'of Ben']]));
        await repository.putAway(ann, ref('alpha'), 'of Ann');
        await harness.removePerson(ann);
        expect(await repository.listPutAway(ann)).toEqual(new Map());
        expect(await repository.putAway(ann, ref('alpha'), 'of Ann')).toBe(false);
        expect(await repository.listPutAway(ben)).toEqual(new Map([[ref('alpha'), 'of Ben']]));
      });
    });

    describe('[review-approve] reminders that are kept back', () => {
      const [alpha, bravo, other] = [ref('alpha'), ref('bravo'), ref('other')];
      let last = 0;
      const undone = (personId = ann, request = 'req-00000001') => ({
        at: at(9),
        entry: {
          id: asAuditEntryId(`4c1b7f20-0000-4000-8000-${String((last += 1)).padStart(12, '0')}`),
          personId,
          accountId: asAccountId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a199'),
          action: 'reminder-wanted-again' as const,
          details: { request },
        },
      });
      const keep = (name = alpha, minute = 1) =>
        harness.keepBack(ann, name, 'left-out', at(minute));
      const leftOut = (minute: number) => ({ reason: 'left-out', since: at(minute) });

      it('stay so until somebody undoes it, whatever becomes of the list', async () => {
        expect(await repository.listKeptBack(ann)).toEqual({ requests: new Map(), damaged: [] });
        await keep(alpha, 1);
        await keep(bravo, 2);
        await save(ann, { changed: [request('alpha')] });
        await save(ann, { removed: 'all', changed: [request('bravo')], waiting: [] });
        expect(await repository.listKeptBack(ann)).toEqual({
          requests: new Map([
            [alpha, leftOut(1)],
            [bravo, leftOut(2)],
          ]),
          damaged: [],
        });

        const before = await storedOf(repository, ann);
        const audited = undone();
        expect(await repository.letReminderGo(ann, alpha, [bravo, other], audited)).toBe(true);
        expect(await repository.listKeptBack(ann)).toEqual({
          requests: new Map([[bravo, leftOut(2)]]),
          damaged: [],
        });
        expect(await harness.auditIds(ann)).toEqual([audited.entry.id]);
        expect(await storedOf(repository, ann)).toStrictEqual(before);
      });

      it('give no entry when none was kept back, or nobody can be written down', async () => {
        await keep(alpha);
        expect(await repository.letReminderGo(ann, bravo, [alpha], undone())).toBe(false);
        expect(await repository.letReminderGo(nobody, alpha, [], undone(nobody))).toBe(false);
        const broken = undone(ann, 'Zoë');
        await expect(repository.letReminderGo(ann, alpha, [], broken)).rejects.toThrow();
        expect((await repository.listKeptBack(ann)).requests.size).toBe(1);
        expect(await harness.auditIds(ann)).toEqual([]);
      });

      it('lose only that they were set aside, and no other reason and no other request', async () => {
        const later = 'of-a-later-version';
        await keep(alpha, 1);
        await harness.keepBack(ann, alpha, later, at(2));
        await keep(bravo, 3);
        await harness.keepBack(ann, bravo, later, at(4));
        expect((await repository.listKeptBack(ann)).requests.get(alpha)).toEqual(leftOut(1));

        expect(await repository.letReminderGo(ann, alpha, [bravo], undone())).toBe(true);
        const rows = [`${alpha} ${later}`, `${bravo} left-out`, `${bravo} ${later}`];
        expect(await harness.keptBackRows(ann)).toEqual(rows);
        expect(await repository.listKeptBack(ann)).toEqual({
          requests: new Map([
            [alpha, { reason: 'unclear', since: at(2) }],
            [bravo, leftOut(3)],
          ]),
          damaged: [],
        });
        // The other reason is nobody's choice here, so there is nothing to undo.
        expect(await repository.letReminderGo(ann, alpha, [bravo], undone())).toBe(false);
        expect(await harness.keptBackRows(ann)).toEqual(rows);
        expect(await harness.auditIds(ann)).toHaveLength(1);
      });

      it('keep another reason also when something else is damaged', async () => {
        const later = 'of-a-later-version';
        await keep(alpha, 1);
        await harness.keepBack(ann, alpha, later, at(2));
        await harness.keepBack(ann, other, later, at(3));
        await keep(bravo, 4);
        await harness.damageKeptBack(ann, bravo, 'checksum');
        expect(await repository.letReminderGo(ann, alpha, [bravo, other], undone())).toBe(true);
        expect(await harness.keptBackRows(ann)).toEqual([
          `${alpha} ${later}`,
          `${bravo} unclear`,
          `${other} ${later}`,
        ]);
      });

      it('stay back when the reason is one that nobody knows, and can be undone', async () => {
        await keep(alpha);
        await harness.damageKeptBack(ann, alpha, 'reason');
        expect(await repository.listKeptBack(ann)).toEqual({
          requests: new Map([[alpha, { reason: 'unclear', since: at(1) }]]),
          damaged: [],
        });
        expect(await repository.letReminderGo(ann, alpha, [bravo], undone())).toBe(true);
        expect((await repository.listKeptBack(ann)).requests).toEqual(new Map());
      });

      it.each(['reference', 'checksum'] as const)(
        'are not forgotten when a %s is damaged: then it can be any of them',
        async (what) => {
          await keep(alpha, 1);
          await keep(bravo, 2);
          await harness.damageKeptBack(ann, alpha, what);
          expect(await repository.listKeptBack(ann)).toEqual({
            requests: new Map([[bravo, leftOut(2)]]),
            damaged: ['reminder_kept_back.request_ref'],
          });

          // Undone for one, all others stay back, each of its own. Nothing is damaged after that.
          expect(await repository.letReminderGo(ann, other, [alpha, bravo], undone())).toBe(true);
          const { damaged, requests } = await repository.listKeptBack(ann);
          expect(damaged).toEqual([]);
          expect(requests).toEqual(
            new Map([
              [bravo, leftOut(2)],
              [alpha, { reason: 'unclear', since: at(9) }],
            ]),
          );
          expect(await repository.letReminderGo(ann, alpha, [bravo, other], undone())).toBe(true);
          expect((await repository.listKeptBack(ann)).requests).toEqual(
            new Map([[bravo, leftOut(2)]]),
          );
        },
      );

      it('[isolation-rule-1] belong to one person, and go with them', async () => {
        await keep(alpha);
        await harness.keepBack(ben, alpha, 'left-out', at(3));
        await harness.damageKeptBack(ann, alpha, 'checksum');
        const ofBen = { requests: new Map([[alpha, leftOut(3)]]), damaged: [] };
        expect(await repository.listKeptBack(ben)).toEqual(ofBen);
        expect(await repository.letReminderGo(ann, alpha, [bravo], undone())).toBe(true);
        expect(await repository.listKeptBack(ben)).toEqual(ofBen);
        await harness.removePerson(ann);
        expect(await repository.listKeptBack(ann)).toEqual({ requests: new Map(), damaged: [] });
        expect(await repository.listKeptBack(ben)).toEqual(ofBen);
      });
    });

    describe('[isolation-rule-1] stored requests of several people', () => {
      it('never touch each other, also with the same references', async () => {
        const ofBen = {
          changed: [request('alpha', { brokerName: 'Of Ben' }), request('bravo')],
          waiting: [letter('alpha', { text: 'Of Ben' })],
          sent: [went('alpha', { text: 'Of Ben' })],
        };
        await save(ben, ofBen);
        const before = await storedOf(repository, ben);
        expect(await repository.list(ann)).toMatchObject({ readAt: undefined, requests: [] });
        expect(await repository.find(ann, ref('alpha'))).toBeUndefined();

        await save(ann, {
          changed: [whole('alpha'), whole('bravo')],
          waiting: [letter('alpha'), letter('bravo')],
          sent: [went('alpha')],
        });
        await repository.addSent(ann, [went('alpha')]);
        expect(await storedOf(repository, ben)).toStrictEqual(before);
        expect(await repository.find(ben, ref('alpha'))).toMatchObject({
          request: { brokerName: 'Of Ben' },
          waiting: [{ text: 'Of Ben' }],
          sent: [{ text: 'Of Ben' }],
        });

        await save(ann, { changed: [], removed: [ref('alpha')], waiting: [] });
        await save(ann, { changed: [], removed: 'all', waiting: [] });
        expect(await storedOf(repository, ben)).toStrictEqual(before);
      });

      it('go with their person, letters included, and with nobody else', async () => {
        const all = {
          changed: [request('alpha')],
          waiting: [letter('alpha')],
          sent: [went('alpha')],
        };
        await save(ann, all);
        await save(ben, all);
        const before = await storedOf(repository, ben);
        await harness.removePerson(ann);
        expect(await repository.load(ann)).toBeUndefined();
        expect(await repository.list(ann)).toMatchObject({ readAt: undefined, requests: [] });
        expect(await repository.find(ann, ref('alpha'))).toBeUndefined();
        expect(await repository.listWaiting(ann)).toEqual([]);
        expect(await storedOf(repository, ben)).toStrictEqual(before);
      });
    });
  });
}
