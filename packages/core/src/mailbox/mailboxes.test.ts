import { mailboxWorld, testHash } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { asPersonId } from '../ids.js';
import { connectionFingerprint } from '../sending/fingerprints.js';
import { MAILBOX_TRIES } from './mailbox-tries.js';
import { REFUSAL_STEP_MS, type Mailboxes, type MailboxResult } from './mailboxes.js';

const { PASSWORD, SETTINGS, mailboxOf, manager, owner, stranger, viewer, zoe } = mailboxWorld;

/** All data is synthetic, and nothing here connects to anything. */

let world: mailboxWorld.World;
let service: Mailboxes;
beforeEach(async () => {
  world = await mailboxWorld.world();
  service = world.service;
});

const input = { settings: SETTINGS, password: PASSWORD };
const save = (more: Partial<typeof input> = {}): Promise<MailboxResult> =>
  service.save(owner, zoe, { ...input, ...more });
/** When a mail server cannot be used, the answer waits. */
const saveAndWait = async (more: Partial<typeof input> = {}): Promise<MailboxResult> => {
  const saving = save(more);
  await world.timers.advance(REFUSAL_STEP_MS);
  return saving;
};
/** Saved, and its first test has passed. */
const connect = async (): Promise<void> => {
  mailboxOf(await save());
  await world.runNext();
};
const reasonOf = (result: { readonly ok: boolean; readonly reason?: string }) =>
  result.ok ? 'ok' : result.reason;
const stored = () => world.credentials.listMailConnections(zoe);

type Change = (who: typeof owner, person?: typeof zoe) => Promise<{ readonly ok: boolean }>;
const EVERY_CHANGE: readonly (readonly [string, Change])[] = [
  ['saving it', (who, person = zoe) => service.save(who, person, input)],
  [
    'choosing what is read',
    (who, person = zoe) => service.changeMailboxesToRead(who, person, ['INBOX']),
  ],
  ['testing it', (who, person = zoe) => service.test(who, person)],
  ['taking it away', (who, person = zoe) => service.remove(who, person)],
  ['choosing to go by hand', (who, person = zoe) => service.chooseByHand(who, person, true)],
  ['choosing not to go by hand', (who, person = zoe) => service.chooseByHand(who, person, false)],
];

describe('[mail-connection] saving a mailbox', () => {
  it('stores it, starts a test, and says that the test runs', async () => {
    expect(await save()).toEqual({
      ok: true,
      mailbox: { state: 'saved', settings: SETTINGS, test: { state: 'running' } },
    });
    const [only] = await stored();
    expect(world.queued).toEqual([{ actor: owner, about: { mailbox: only?.id } }]);
    expect(world.noted()).toEqual(['mailbox-connected']);
  });

  it('replaces the one that is there, with all that belongs to it', async () => {
    await connect();
    world.noted();
    const settings = { ...SETTINGS, username: 'zoe.two@example.org' };
    const mailbox = mailboxOf(await save({ settings, password: 'marker-new' }));
    expect(mailbox).toEqual({ state: 'saved', settings, test: { state: 'running' } });
    expect(await stored()).toHaveLength(1);
    expect(world.noted()).toEqual(['mailbox-changed']);
    expect(await service.isConnected(zoe)).toBe(false);
  });

  it('keeps only settings that were checked and tidied', async () => {
    const settings = { ...SETTINGS, username: ' zoe@example.org ' };
    expect(mailboxOf(await save({ settings })).settings).toEqual(SETTINGS);
    expect((await stored())[0]?.settings).toEqual(SETTINGS);
  });

  it('says everything that is wrong at once, by the names that were sent, and looks nothing up', async () => {
    const settings = { ...SETTINGS, sending: { ...SETTINGS.sending, host: 'http://x' } };
    const refused = await save({ settings, password: 'pässwort-marker' });
    expect(refused).toMatchObject({
      ok: false,
      reason: 'invalid',
      problems: [{ field: 'settings.sending.host' }, { field: 'password' }],
    });
    expect(JSON.stringify(refused)).not.toContain('marker');
    expect(world.names.asked).toEqual([]);
    expect(await stored()).toEqual([]);
  });

  it('keeps the password exactly as it was typed', async () => {
    await save({ password: ' two spaces ' });
    const seen: string[] = [];
    world.mailCheck.ask = (mailbox) => {
      seen.push(mailbox.password.reveal());
      return Promise.resolve({ outcome: 'taken', refused: [], leftOut: 0 });
    };
    await world.runNext();
    expect(seen).toEqual([' two spaces ']);
  });

  it.each([
    ['the address of the person', 'hotmail.com', 'example.org'],
    ['the name to log in with', 'example.org', 'outlook.com'],
  ])('stops when the provider cannot work, by %s', async (_what, ofPerson, ofLogin) => {
    const [email, username] = [`zoe@${ofPerson}`, `zoe@${ofLogin}`];
    await world.people.changeProfile(zoe, 1, { profile: { name: 'Zoe', email, place: 'uk' } });
    const refused = await save({ settings: { ...SETTINGS, username } });
    expect(refused).toMatchObject({ ok: false, reason: 'mail-provider-unsupported' });
    expect(refused).toHaveProperty('message', expect.stringContaining('Microsoft'));
    expect(await stored()).toEqual([]);
    expect(world.names.asked).toEqual([]);
  });

  it.each([
    ['sending', 3000],
    ['reading', 5432],
  ] as const)('refuses for %s a port that the app or its database uses', async (use, port) => {
    world.allowed.allow({ host: `made-up.example.org`, port, use });
    const settings = { ...SETTINGS, [use]: { ...SETTINGS[use], port } };
    expect(await save({ settings })).toMatchObject({
      ok: false,
      reason: 'invalid',
      problems: [{ field: `settings.${use}.port` }],
      problemCode: 'MAILBOX-01',
    });
    expect(await stored()).toEqual([]);
  });

  it.each([
    ['sending', 'smtp.example.org'],
    ['reading', 'imap.example.org'],
  ] as const)(
    'refuses a server for %s that is not on the internet, in the words for one that nobody knows',
    async (server, host) => {
      world.names.set(host, ['192.168.1.10']);
      const inside = await saveAndWait();
      world.names.set(host, []);
      const unknown = await saveAndWait();
      expect(inside).toMatchObject({ ok: false, reason: 'mail-server-unusable', server });
      expect(unknown).toEqual(inside);
      expect(await stored()).toEqual([]);
      expect(world.queued).toEqual([]);
    },
  );

  it.each([
    [0, 1],
    [1_700, 1],
    [REFUSAL_STEP_MS, 1],
    // Nobody waits longer than that for a name.
    [60_000, 4],
  ])('says so only at a whole step, when a name took %i ms', async (took, steps) => {
    const { names, timers } = world;
    names.addressesOf = () =>
      new Promise((resolve) => {
        timers.after(took, () => {
          resolve(['192.168.1.10']);
        });
      });
    let isAnswered = false;
    const saving = save().finally(() => (isAnswered = true));
    await timers.advance(steps * REFUSAL_STEP_MS - 1);
    expect(isAnswered).toBe(false);
    await timers.advance(1);
    expect(isAnswered).toBe(true);
    expect(reasonOf(await saving)).toBe('mail-server-unusable');
  });

  it('looks up the names of one account one after the other, and holds up nobody else', async () => {
    const ben = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a07');
    const { names, people, timers } = world;
    people.addWithoutProfile(ben, stranger.accountId);
    names.set('smtp.example.org', 'silent');
    const [first, second] = [save(), save()];
    await timers.advance(0);
    expect(names.asked).toEqual(['smtp.example.org']);
    names.set('smtp.example.org', ['198.17.0.1']);
    expect(reasonOf(await service.save(stranger, ben, input))).toBe('ok');
    await timers.advance(60_000);
    expect([reasonOf(await first), reasonOf(await second)]).toEqual(['mail-server-unusable', 'ok']);
  });

  it('takes a server at home once an admin allowed it', async () => {
    world.names.set('smtp.example.org', ['192.168.1.10']).set('imap.example.org', ['192.168.1.10']);
    world.allowed.allow(
      { host: 'smtp.example.org', port: 465, use: 'sending' },
      { host: 'imap.example.org', port: 993, use: 'reading' },
    );
    expect(reasonOf(await save())).toBe('ok');
  });

  it('keeps one mailbox when two are saved at once, and the last test is about that one', async () => {
    const results = await Promise.all(
      ['one', 'two'].map((name) =>
        save({
          settings: { ...SETTINGS, username: `${name}@example.org` },
          password: `marker-${name}`,
        }),
      ),
    );
    expect(results.map(reasonOf)).toEqual(['ok', 'ok']);
    const [only, ...more] = await stored();
    expect(more).toEqual([]);
    const user = String(only?.settings['username']).replace('@example.org', '');
    const seen: string[] = [];
    world.mailCheck.ask = ({ settings, password }) => {
      seen.push(`${settings.username} ${password.reveal()}`);
      return Promise.resolve({ outcome: 'taken', refused: [], leftOut: 0 });
    };
    while (world.queued.length > 0) await world.runNext();
    expect(new Set(seen)).toEqual(new Set([`${user}@example.org marker-${user}`]));
    expect([...world.noted()].sort()).toEqual(['mailbox-changed', 'mailbox-connected']);
    expect(await service.isConnected(zoe)).toBe(true);
  });

  it('is saved all the same when no test can be started, and says that there was none', async () => {
    const broken = new Error(`made-up ${PASSWORD}`);
    world.failNextQueue(broken);
    expect(mailboxOf(await save())).toMatchObject({ state: 'saved', test: { state: 'never' } });
    expect(world.logger.entries.at(-1)).toMatchObject({
      level: 'error',
      fields: { personId: zoe },
    });
    expect(world.logger.contains('marker')).toBe(false);
  });
});

describe('[isolation-rule-2] who may see and change a mailbox', () => {
  it.each(EVERY_CHANGE)('leaves %s to the owner', async (_what, change) => {
    await connect();
    world.noted();
    const before = await stored();
    expect(await change(manager)).toMatchObject({ ok: false, reason: 'only-the-owner' });
    expect(await change(viewer)).toMatchObject({ reason: 'insufficient_right' });
    expect(await change(stranger)).toMatchObject({ reason: 'no_access' });
    const nobody = asPersonId('bbbbbbbb-0000-4000-8000-00000000ffff');
    expect(await change(owner, nobody)).toMatchObject({ reason: 'no_such_person' });
    expect(await stored()).toEqual(before);
    expect(world.queued).toEqual([]);
    expect(world.noted()).toEqual([]);
  });

  it('shows it to those who manage the person, without anything secret', async () => {
    await connect();
    for (const who of [owner, manager]) {
      const found = await service.find(who, zoe);
      expect(mailboxOf(found)).toMatchObject({ state: 'saved', settings: SETTINGS });
      expect(JSON.stringify(found)).not.toMatch(/marker|sealed/);
    }
    expect(reasonOf(await service.find(viewer, zoe))).toBe('insufficient_right');
    expect(reasonOf(await service.find(stranger, zoe))).toBe('no_access');
  });

  it('tells whoever may not change it nothing about what is wrong with what they sent', async () => {
    const wrong = { settings: {}, password: '' } as unknown as typeof input;
    expect(await service.save(manager, zoe, wrong)).toEqual({
      ok: false,
      reason: 'only-the-owner',
    });
    expect(world.names.asked).toEqual([]);
  });
});

describe('[mail-connection] changing only what is read', () => {
  it('needs no password, starts a test, and forgets what was tested before', async () => {
    await connect();
    world.noted();
    const result = await service.changeMailboxesToRead(owner, zoe, ['inbox', 'Junk']);
    expect(mailboxOf(result)).toEqual({
      state: 'saved',
      settings: { ...SETTINGS, mailboxes: ['INBOX', 'Junk'] },
      test: { state: 'running' },
    });
    expect(await service.isConnected(zoe)).toBe(false);
    await world.runNext();
    expect(await service.isConnected(zoe)).toBe(true);
    expect(world.noted()).toEqual(['mailbox-changed']);
  });

  it('does not keep a test that began before it', async () => {
    mailboxOf(await save());
    world.mailCheck.whileAsked = async () => {
      world.mailCheck.whileAsked = undefined;
      mailboxOf(await service.changeMailboxesToRead(owner, zoe, ['INBOX']));
    };
    await world.runNext();
    expect(await service.isConnected(zoe)).toBe(false);
    await world.runNext();
    expect(await service.isConnected(zoe)).toBe(true);
  });

  it('goes back to the usual ones, and does nothing when nothing changes', async () => {
    await connect();
    mailboxOf(await service.changeMailboxesToRead(owner, zoe, ['INBOX']));
    await world.runNext();
    mailboxOf(await service.changeMailboxesToRead(owner, zoe, undefined));
    await world.runNext();
    world.noted();
    const same = mailboxOf(await service.changeMailboxesToRead(owner, zoe, undefined));
    expect(same).toMatchObject({ settings: SETTINGS, test: { state: 'passed' } });
    expect(world.queued).toEqual([]);
    expect(world.noted()).toEqual([]);
  });

  it('says what is wrong with the names, and that there is no mailbox', async () => {
    expect(reasonOf(await service.changeMailboxesToRead(owner, zoe, ['INBOX']))).toBe('no-mailbox');
    await connect();
    expect(await service.changeMailboxesToRead(owner, zoe, ['Junk'])).toMatchObject({
      reason: 'invalid',
      problems: [{ field: 'mailboxes' }],
    });
    expect(await service.isConnected(zoe)).toBe(true);
  });
});

describe('[mail-connection] testing a mailbox again', () => {
  it('starts one test, however often somebody presses', async () => {
    await connect();
    const pressed = await Promise.all([1, 2, 3].map(() => service.test(owner, zoe)));
    expect(pressed.map((each) => mailboxOf(each).test)).toEqual(
      [1, 2, 3].map(() => ({ state: 'running' })),
    );
    await service.test(owner, zoe);
    expect(world.queued).toHaveLength(1);
  });

  it('is refused when there is nothing to test', async () => {
    expect(reasonOf(await service.test(owner, zoe))).toBe('no-mailbox');
  });

  it('does not try again with a password that was refused twice, until there is a new one', async () => {
    const refusedOnce = {
      outcome: 'stopped',
      problem: 'wrong-password',
      reason: 'made-up',
      refused: [],
      leftOut: 0,
    } as const;
    world.mailCheck.answer = refusedOnce;
    mailboxOf(await save());
    await world.runNext();
    expect(mailboxOf(await service.find(owner, zoe)).state).toBe('saved');
    // Another folder is no new password.
    mailboxOf(await service.changeMailboxesToRead(owner, zoe, ['INBOX']));
    await world.runNext();
    const found = mailboxOf(await service.find(owner, zoe));
    expect(found).toMatchObject({ state: 'reconnect', test: { problem: 'wrong-password' } });

    expect(mailboxOf(await service.test(owner, zoe)).state).toBe('reconnect');
    mailboxOf(await service.changeMailboxesToRead(owner, zoe, ['INBOX', 'Junk']));
    expect(world.queued).toEqual([]);
    expect(world.mailCheck.asked).toHaveLength(2);

    world.mailCheck.answer = { outcome: 'taken', refused: [], leftOut: 0 };
    mailboxOf(await save({ password: 'marker-new' }));
    await world.runNext();
    expect(mailboxOf(await service.find(owner, zoe)).test.state).toBe('passed');
  });

  it('asks to connect again when the password does not open any more, and tests nothing', async () => {
    await connect();
    world.box.isLost = true;
    expect(mailboxOf(await service.test(owner, zoe)).state).toBe('reconnect');
    expect(world.queued).toEqual([]);
    expect(await service.isConnected(zoe)).toBe(false);
  });
});

describe('[abuse-limits] how often a mail server can be asked', () => {
  const TOO_OFTEN = { ok: false, reason: 'too-often', seconds: expect.any(Number) as number };

  it('is limited for each person, whether somebody saves, tests or changes the folders', async () => {
    const wrong = { ...input, settings: { ...SETTINGS, username: 'x@example.org' } };
    for (let index = 0; index < MAILBOX_TRIES.ofPerson.atOnce; index += 1) {
      const pick = index % 3;
      const result =
        pick === 0
          ? await service.save(owner, zoe, wrong)
          : pick === 1
            ? await service.test(owner, zoe)
            : await service.changeMailboxesToRead(owner, zoe, ['INBOX', String(index)]);
      expect(reasonOf(result)).toBe('ok');
      while (world.queued.length > 0) await world.runNext();
    }
    const before = await stored();
    const lookups = world.names.asked.length;
    expect(await save()).toEqual(TOO_OFTEN);
    expect(await service.test(owner, zoe)).toEqual(TOO_OFTEN);
    expect(await service.changeMailboxesToRead(owner, zoe, ['INBOX'])).toEqual(TOO_OFTEN);
    expect(await stored()).toEqual(before);
    expect(world.names.asked).toHaveLength(lookups);
    const refused = await save();
    await world.timers.advance((refused as { seconds: number }).seconds * 1000);
    expect(reasonOf(await save())).toBe('ok');
  });

  it('counts a server that was refused, so that nobody can ask for one name after another', async () => {
    world.names.set('smtp.example.org', []);
    for (let index = 0; index < MAILBOX_TRIES.ofPerson.atOnce; index += 1) {
      expect(reasonOf(await saveAndWait())).toBe('mail-server-unusable');
    }
    expect(await save()).toEqual(TOO_OFTEN);
  });

  const more = async (count: number, who: typeof owner, from: number) => {
    const people = Array.from({ length: count }, (_, index) =>
      asPersonId(`dddddddd-0000-4000-8000-${String(from + index).padStart(12, '0')}`),
    );
    for (const [index, id] of people.entries()) {
      await world.people.add({
        id,
        owner: who.accountId,
        displayName: 'Made-up',
        startingSet: 'people-search',
        workContacts: false,
        reviewMode: 'every_batch',
        profile: { name: `Person ${String(from + index)}`, email: 'p@example.org', place: 'uk' },
        consent: undefined,
      });
    }
    return people;
  };

  it('is limited for each account, whatever number of people it adds', async () => {
    const { atOnce } = MAILBOX_TRIES.ofAccount;
    const people = await more(atOnce + 1, owner, 1);
    const results = [];
    for (const id of people) results.push(await service.save(owner, id, input));
    expect(results.filter(({ ok }) => ok)).toHaveLength(atOnce);
    expect(results.at(-1)).toEqual(TOO_OFTEN);
    // Somebody else can go on.
    const [other] = await more(1, stranger, 500);
    expect(reasonOf(await service.save(stranger, other ?? zoe, input))).toBe('ok');
  });

  it('is limited for everybody together', async () => {
    const accounts = Array.from({ length: 10 }, (_, index) => ({
      ...owner,
      accountId: `eeeeeeee-0000-4000-8000-${String(index).padStart(12, '0')}`,
    })) as unknown as (typeof owner)[];
    let passed = 0;
    for (const [index, who] of accounts.entries()) {
      for (const id of await more(MAILBOX_TRIES.ofAccount.atOnce, who, index * 100)) {
        if ((await service.save(who, id, input)).ok) passed += 1;
      }
    }
    expect(passed).toBe(MAILBOX_TRIES.ofAll.atOnce);
  });

  it('takes no try for what is refused without asking anybody', async () => {
    for (let index = 0; index < 50; index += 1) {
      expect(reasonOf(await save({ password: '' }))).toBe('invalid');
      expect(reasonOf(await service.save(manager, zoe, input))).toBe('only-the-owner');
    }
    expect(reasonOf(await save())).toBe('ok');
  });
});

describe('[send-approved] an approval that waits while the mailbox changes', () => {
  const fingerprint = async () => {
    const [only] = await stored();
    return only && connectionFingerprint(only, testHash);
  };

  it('fits no other login or server, and still fits other folders or a new password', async () => {
    await connect();
    const approved = await fingerprint();
    expect(approved).toBeDefined();
    mailboxOf(await save({ password: 'marker-new' }));
    mailboxOf(await service.changeMailboxesToRead(owner, zoe, ['INBOX']));
    expect(await fingerprint()).toBe(approved);

    mailboxOf(await save({ settings: { ...SETTINGS, username: 'zoe.two@example.org' } }));
    expect(await fingerprint()).not.toBe(approved);
    const sending = { ...SETTINGS.sending, port: 587 };
    mailboxOf(await save({ settings: { ...SETTINGS, sending } }));
    expect(await fingerprint()).not.toBe(approved);
    // Nobody can go around it by taking the mailbox away and adding the same one again.
    await service.remove(owner, zoe);
    mailboxOf(await save());
    expect(await fingerprint()).not.toBe(approved);
  });
});

describe('[mail-connection] taking a mailbox away', () => {
  it('removes it with its password, and leaves nothing for a test that runs', async () => {
    mailboxOf(await save());
    world.mailCheck.whileAsked = async () => {
      expect(await service.remove(owner, zoe)).toEqual({ ok: true });
    };
    await world.runNext();
    expect(await stored()).toEqual([]);
    expect(mailboxOf(await service.find(owner, zoe))).toEqual({
      state: 'none',
      settings: undefined,
      test: { state: 'never' },
      sendsByHand: true,
    });
    expect(world.noted()).toEqual(['mailbox-connected', 'mailbox-removed']);
  });

  it('does no harm the second time, and leaves no second entry', async () => {
    await connect();
    await service.remove(owner, zoe);
    world.noted();
    expect(await service.remove(owner, zoe)).toEqual({ ok: true });
    expect(world.noted()).toEqual([]);
  });
});

describe('[mailbox] sending every letter by hand', () => {
  const byHand = async () => mailboxOf(await service.find(owner, zoe)).sendsByHand;
  const choose = (yes: boolean) => service.chooseByHand(owner, zoe, yes);

  it('is no choice of anybody at first, and can be switched on and off', async () => {
    expect(await byHand()).toBeUndefined();
    expect(mailboxOf(await choose(true))).toMatchObject({ state: 'none', sendsByHand: true });
    expect(await byHand()).toBe(true);
    expect(mailboxOf(await choose(false))).not.toHaveProperty('sendsByHand');
    expect(await byHand()).toBeUndefined();
  });

  it('is in the audit trail each time that it changes, and not when it stays as it was', async () => {
    await choose(false);
    for (const yes of [true, true, false, false]) await choose(yes);
    expect(world.audit.written).toMatchObject(
      [true, false].map((on) => ({
        ...{ action: 'sending-by-hand-switched', details: { on } },
        ...{ personId: zoe, accountId: owner.accountId },
      })),
    );
  });

  it('ends when a mailbox is connected, whatever its test says', async () => {
    await choose(true);
    world.noted();
    expect(mailboxOf(await save())).not.toHaveProperty('sendsByHand');
    expect((await world.people.find(zoe))?.sendsByHand).toBe(false);
    expect(world.noted()).toEqual(['mailbox-connected']);
  });

  it('stays when a mailbox is refused', async () => {
    await choose(true);
    expect(reasonOf(await save({ password: '' }))).toBe('invalid');
    expect(await byHand()).toBe(true);
  });

  it('is no choice while a mailbox is connected, and changes nothing about that one', async () => {
    await connect();
    world.noted();
    const before = await stored();
    expect(mailboxOf(await choose(true))).toMatchObject({ state: 'saved' });
    expect(await byHand()).toBeUndefined();
    expect(await stored()).toEqual(before);
    expect((await world.people.find(zoe))?.sendsByHand).toBe(false);
    expect(world.noted()).toEqual([]);
  });

  it('is what somebody does who takes the mailbox away, and not who has none to take', async () => {
    await service.remove(owner, zoe);
    expect(await byHand()).toBeUndefined();
    await connect();
    await service.remove(owner, zoe);
    expect(await byHand()).toBe(true);
  });

  it('is not counted beside a mailbox, also when both are stored', async () => {
    await connect();
    await world.people.rememberByHand(zoe, true);
    expect(await byHand()).toBeUndefined();
    expect(await service.sendsByHand(zoe)).toBe(false);
    for (const { id } of await stored()) await world.store.removeMailConnection(zoe, id);
    expect(await service.sendsByHand(zoe)).toBe(true);
  });
});

describe('[isolation-rule-6] what is stored and cannot be used', () => {
  it('is never shown as it is stored', async () => {
    await world.credentials.addMailConnection({
      id: 'cccccccc-0000-4000-8000-0000000000ff',
      personId: zoe,
      kind: 'made-up',
      preset: undefined,
      settings: { username: 'x', password: 'marker-in-the-settings' },
      lastTest: { at: new Date(0), result: 'marker-result' },
      sealedSecret: world.box.seal(PASSWORD, {
        kind: 'mail-connection',
        personId: zoe,
        connectionId: 'cccccccc-0000-4000-8000-0000000000ff',
      }),
    });
    expect(mailboxOf(await service.find(owner, zoe))).toEqual({
      state: 'reconnect',
      settings: undefined,
      test: { state: 'never' },
    });
    expect(await service.isConnected(zoe)).toBe(false);
    expect(reasonOf(await service.changeMailboxesToRead(owner, zoe, ['INBOX']))).toBe('ok');
    expect(world.queued).toEqual([]);
  });
});
