import {
  asJobId,
  asRequestRef,
  whatToAct,
  type Actor,
  type KnownRequest,
  type LettersToCheck,
  type Overview,
  type PersonLine,
  type RequestAnswer,
  type RunAnswer,
  type WaitingLetter,
} from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import {
  NOBODY,
  ZOE,
  admin,
  manager,
  owner,
  stranger,
  viewer,
  world,
  type World,
} from '../people/people-world.test-helper.js';

/** All data is synthetic. */
const at = (day: number): Date => new Date(Date.UTC(2026, 11, day, 9));
const COMPANY = asRequestRef('req-0000000a');
const OTHER = asRequestRef('req-0000000b');

/** Its letter went, nobody answered, and a reminder is due. */
const late = (more: Partial<KnownRequest> = {}): KnownRequest => ({
  ref: COMPANY,
  brokerKey: 'company-a',
  brokerName: 'Company a',
  ownPhoneCompany: false,
  state: 'sent',
  via: 'email',
  law: 'uk_gdpr',
  sentAt: at(1),
  dueAt: at(20),
  answer: 'not_sent',
  reminder: 'queued',
  sendRefused: false,
  byHandOnly: false,
  log: [],
  ...more,
});
const reminder = (ref = COMPANY, brokerName = 'Company a'): WaitingLetter => ({
  ...{ ref, kind: 'reminder', followUp: 'reminder', brokerName, byHandOnly: false },
  ...{ to: 'privacy@example.org', subject: 'Reminder', text: 'Nothing came.' },
});

async function stored(
  it: World,
  changed: readonly KnownRequest[],
  waiting: readonly WaitingLetter[],
): Promise<void> {
  const version = (await it.requests.load(ZOE))?.version ?? '';
  const changes = { readAt: at(28), readFrom: undefined, removed: 'all', sent: [] } as const;
  expect(await it.requests.save(ZOE, version, { ...changes, changed, waiting })).toBe(true);
}
/** As after a job that was stopped right after the removal tool wrote both reminders. */
async function withReminders(): Promise<World> {
  const it = await world();
  await it.addPerson();
  const other = { ref: OTHER, brokerKey: 'company-b', brokerName: 'Company b' };
  await stored(it, [late(), late(other)], [reminder(), reminder(OTHER, 'Company b')]);
  return it;
}

const url = (path: string, person = ZOE) => `/api/people/${person}/${path}`;
const undo = (it: World, who: Actor, ref = COMPANY as string, person = ZOE) =>
  it.ask(who, 'DELETE', url(`requests/${ref}/reminder-left-out`, person));
const get = async <Answer>(it: World, path: string, who = owner): Promise<Answer> => {
  const answer = await it.ask(who, 'GET', url(path));
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json<Answer>();
};
const one = (it: World, ref = COMPANY, who = owner) =>
  get<RequestAnswer>(it, `requests/${ref}`, who);
const keptBack = async (it: World) => {
  const { damaged, requests } = await it.requests.listKeptBack(ZOE);
  return [damaged.length, [...requests].map(([ref, { reason }]) => [ref, reason])];
};

describe('[review-approve] a reminder that somebody left out', () => {
  it('is nowhere among what waits, also when the removal tool has it, and the other one is', async () => {
    const it = await withReminders();
    const all = await get<Overview>(it, 'overview');
    expect(all.toDo.map(({ company }) => company)).toEqual(['Company a', 'Company b']);
    it.requests.keepBack(ZOE, [COMPANY], at(21));

    const { toDo } = await get<Overview>(it, 'overview');
    expect(toDo.map(({ company }) => company)).toEqual(['Company b']);
    const { letters, listVersion } = await get<LettersToCheck>(it, 'letters');
    expect(letters.map(({ company }) => company)).toEqual(['Company b']);
    expect(listVersion).toBe((await it.requests.load(ZOE))?.lettersVersion);
    const [line] = (await it.ask(owner, 'GET', '/api/people')).json<{
      people: readonly PersonLine[];
    }>().people;
    expect(line?.needsYou).toBe(1);
    const shown = await one(it);
    expect(shown.waiting).toEqual([]);
    expect(shown.toDo).toBeUndefined();
    expect(shown.reminderKeptBack).toBe('left-out');
    expect((await one(it, OTHER)).waiting).toHaveLength(1);
    expect(await one(it, OTHER)).not.toHaveProperty('reminderKeptBack');
  });

  it('[status-mapping] has nothing to undo while nothing goes to the company', async () => {
    const it = await withReminders();
    it.requests.keepBack(ZOE, [COMPANY], at(21));
    await it.requests.saveNotCovered(ZOE, [COMPANY]);
    // Before and after it is time to complain.
    expect(await one(it)).not.toHaveProperty('reminderKeptBack');
    it.clock.advanceMs(30 * 86_400_000);
    const late = await one(it);
    expect(late.toDo).toBe('complain');
    expect(late).not.toHaveProperty('reminderKeptBack');
  });

  it('does not make a job that could not take it out need anybody', async () => {
    const it = await withReminders();
    const letters = [{ ref: COMPANY, followUp: 'reminder', fingerprint: 'a'.repeat(64) }];
    const id = asJobId('job-act');
    await it.jobRepository.add({
      ...{ id, personId: ZOE, kind: 'act', requestedBy: owner.accountId, createdAt: at(21) },
      arguments: whatToAct('set-aside', letters),
    });
    await it.jobRepository.claimNext({ mark: 'mark', startedAt: at(21), except: [] });
    const end = {
      state: 'failed',
      exitCode: 1,
      finishedAt: at(21),
      failure: 'letters-changed',
    } as const;
    await it.jobRepository.finish({ id, mark: 'mark' }, end);
    const reasons = async () =>
      (await get<{ runs: readonly RunAnswer[] }>(it, 'runs')).runs.map(
        ({ needs }) => needs?.reason,
      );
    expect(await reasons()).toEqual(['letters-stayed']);
    it.requests.keepBack(ZOE, [COMPANY], at(21));
    expect(await reasons()).toEqual([undefined]);
  });

  it('can go again when the owner says so, which the audit trail says', async () => {
    const it = await withReminders();
    it.requests.keepBack(ZOE, [COMPANY, OTHER], at(21));
    const answer = await undo(it, owner);
    expect([answer.statusCode, answer.body]).toEqual([200, '{}']);
    expect(await keptBack(it)).toEqual([0, [[OTHER, 'left-out']]]);
    expect(await one(it)).not.toHaveProperty('reminderKeptBack');
    expect(it.requests.audited).toMatchObject([
      {
        action: 'reminder-wanted-again',
        accountId: owner.accountId,
        details: { request: COMPANY },
      },
    ]);
    // Said twice, it is done once.
    expect((await undo(it, owner)).statusCode).toBe(200);
    expect(it.requests.audited).toHaveLength(1);
  });

  it('keeps all others back when what is stored is damaged, each of its own', async () => {
    const it = await withReminders();
    it.requests.keepBack(ZOE, [COMPANY], at(21)).damageKeptBack(ZOE, COMPANY);
    const overview = await get<Overview>(it, 'overview');
    expect(overview.toDo).toEqual([]);
    expect((await one(it, OTHER)).reminderKeptBack).toBe('unclear');
    expect((await undo(it, owner)).statusCode).toBe(200);
    expect(await keptBack(it)).toEqual([0, [[OTHER, 'unclear']]]);
  });

  it('[isolation-rule-2] is undone only by the owner', async () => {
    const it = await withReminders();
    it.requests.keepBack(ZOE, [COMPANY], at(21));
    for (const [who, status, reason] of [
      [manager, 403, 'only-the-owner'],
      [viewer, 403, 'insufficient_right'],
      [stranger, 404, 'no_access'],
      [admin, 404, 'no_access'],
    ] as const) {
      expect((await undo(it, who)).statusCode).toBe(status);
      expect(await it.requestAnswers.letReminderGo(who, ZOE, COMPANY)).toEqual({
        ok: false,
        reason,
      });
    }
    expect(await keptBack(it)).toEqual([0, [[COMPANY, 'left-out']]]);
    // Everybody who may see the person sees why none goes.
    for (const who of [manager, viewer]) {
      expect((await one(it, COMPANY, who)).reminderKeptBack).toBe('left-out');
    }
  });

  it('[isolation-rule-2] is not found where there is no such request or person', async () => {
    const it = await withReminders();
    for (const ref of ['req-000000ff', 'not%20one']) {
      expect((await undo(it, owner, ref)).statusCode).toBe(404);
    }
    expect((await undo(it, owner, COMPANY, NOBODY)).statusCode).toBe(404);
    expect(it.requests.audited).toEqual([]);
  });
});

describe('[status-mapping] a request whose reminder somebody left out', () => {
  const withOne = async (more: Partial<KnownRequest>): Promise<World> => {
    const it = await world();
    await it.addPerson();
    await stored(it, [late({ reminder: 'not_written', ...more })], []);
    it.requests.keepBack(ZOE, [COMPANY], at(21));
    return it;
  };
  const LOG = [
    '2026-12-20  Reminder written.',
    '2026-12-21  Reminder set aside, not sent.',
    '2026-12-22  Reminder written.',
    '2026-12-22  Reminder set aside, not sent.',
  ];

  it('says what comes next, which is no reminder, and has its history once', async () => {
    const it = await withOne({ dueAt: at(28), log: LOG });
    const shown = await one(it);
    expect(shown.next).toEqual({
      what: 'complain',
      at: new Date(Date.UTC(2027, 0, 11, 9)).toISOString(),
    });
    expect(shown.timeline.map((entry) => entry.kind)).toEqual([
      'note',
      'reminder-left-out',
      'note',
    ]);
  });

  it('can be complained about after the time, and says that no reminder went', async () => {
    const it = await withOne({ dueAt: at(2) });
    const shown = await one(it);
    expect(shown).toMatchObject({
      toDo: 'complain',
      status: { bucket: 'needs_escalation', label: 'No result, and no reminder went' },
      reminderKeptBack: 'left-out',
    });
  });

  it('can still be complained about after an undo, until a reminder went', async () => {
    const it = await withOne({ dueAt: at(2) });
    expect((await undo(it, owner)).statusCode).toBe(200);
    const undone = await one(it);
    expect(undone).toMatchObject({
      toDo: 'complain',
      status: { bucket: 'needs_escalation', label: 'No result, and no reminder went' },
    });
    expect(undone).not.toHaveProperty('reminderKeptBack');
    expect(JSON.stringify(undone.status)).not.toContain('We wait');

    await stored(it, [late({ dueAt: at(2) })], [reminder()]);
    expect(await one(it)).toMatchObject({
      toDo: 'check-letter',
      status: { note: expect.stringContaining('You can complain to') as string },
    });
  });

  it('tells a helper who can undo it, and not that they did it', async () => {
    const it = await withOne({ dueAt: at(28) });
    const noteFor = async (who: Actor) => JSON.stringify((await one(it, COMPANY, who)).status);
    expect(await noteFor(owner)).toContain('You set the reminder aside.');
    for (const who of [manager, viewer]) {
      const note = await noteFor(who);
      expect(note).toContain('Only the owner of these requests can undo that.');
      expect(note).not.toMatch(/\byou\b/i);
    }
  });

  it('has no button for it once it is settled, or once the reminder went', async () => {
    for (const more of [
      { state: 'done', answeredAt: at(22) },
      { reminder: 'sent', remindedAt: at(21) },
    ] as const) {
      expect(await one(await withOne(more))).not.toHaveProperty('reminderKeptBack');
    }
  });
});
