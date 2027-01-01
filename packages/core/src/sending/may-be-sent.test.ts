import { testHash, sendingWorld } from '@unlisted/testing';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { FolderDetails } from '../ports/folder-details.js';
import type { SendingBegin } from '../ports/sending-repository.js';
import type { KeptBack } from '../requests/kept-back.js';
import { connectionFingerprint, fingerprintOf, mailboxFingerprint } from './fingerprints.js';
import { mayBeSent, type SendingNow, type SendingYes } from './may-be-sent.js';
import type { StoredSending } from './sending.js';

const { BY_HAND, FIRST, MAILBOX, NOW, REMINDER, SECOND, helper, letter, owner, shown, world, zoe } =
  sendingWorld;
type World = sendingWorld.World;

/** The first and the reminder are to go, and the second is set aside. */
async function approvedWorld() {
  const it = await world();
  const sendId = await it.approved({
    letters: [FIRST, REMINDER].map(shown),
    setAside: [shown(SECOND)],
  });
  const sending = await it.sendings.find(zoe, sendId);
  if (sending === undefined) throw new Error('Expected a send');
  return { ...it, sending };
}

/** Everything as it is now, as the job reads it. */
const nowIn = async (
  { now }: World,
  more: Partial<SendingNow> = {},
  versionIn: Awaited<ReturnType<FolderDetails['versionIn']>> = 1,
): Promise<SendingNow> => now({ folderVersion: versionIn, ...more });

const begun = (sending: StoredSending): StoredSending => ({ ...sending, beganAt: NOW });
const OK = { ok: true, yes: expect.anything() as unknown };
const no = (reason: string): object => ({ ok: false, reason });

describe('[review-approve] whether an approval may be sent now', () => {
  it('is yes while everything is as it was shown, in whatever order the letters wait', async () => {
    const it = await approvedWorld();
    expect(mayBeSent(it.sending, await nowIn(it), testHash)).toEqual(OK);
    const waiting = [BY_HAND, REMINDER, SECOND, FIRST];
    expect(mayBeSent(it.sending, await nowIn(it, { waiting }), testHash)).toEqual(OK);
  });

  it('is no when the details changed, and after the person agreed to the new ones as well', async () => {
    const it = await approvedWorld();
    const { person, people, sending } = it;
    const { profile, profileVersion } = await person();
    if (profile === undefined) throw new Error('Expected details');
    const change = { profile: { ...profile, city: 'Leeds' }, owner: owner.accountId };
    await people.changeProfile(zoe, profileVersion, { ...change, consent: undefined });
    expect(mayBeSent(sending, await nowIn(it), testHash)).toEqual(no('no-consent'));

    const again = await approvedWorld();
    const consent = {
      ...{ givenBy: owner.accountId, givenAt: NOW, givenFor: 'self' as const },
      wording: 'I agree',
    };
    await again.people.changeProfile(zoe, profileVersion, { ...change, consent });
    expect(mayBeSent(again.sending, await nowIn(again, {}, 2), testHash)).toEqual(
      no('details-changed'),
    );
  });

  it('is no after the agreement was taken back, and for one that was given again', async () => {
    const it = await approvedWorld();
    await it.people.takeBackConsent(zoe, { by: owner.accountId, at: NOW });
    expect(mayBeSent(it.sending, await nowIn(it), testHash)).toEqual(no('no-consent'));

    const again = await approvedWorld();
    const person = await again.person();
    if (person.consent === undefined) throw new Error('Expected a consent');
    // The same words for the same details, a minute later.
    const consent = { ...person.consent, givenAt: new Date(NOW.getTime() + 60_000) };
    const now = await nowIn(again, { person: { ...person, consent } });
    expect(mayBeSent(again.sending, now, testHash)).toEqual(no('consent-changed'));
  });

  it('is no unless whoever approved still owns the person', async () => {
    const it = await approvedWorld();
    const byGrant = await it.access.authorise(helper, zoe, 'manage');
    expect(byGrant).toMatchObject({ allowed: true });
    for (const [access, reason] of [
      [byGrant, 'not-allowed'],
      [{ allowed: false, reason: 'no_access' }, 'not-allowed'],
      [{ allowed: false, reason: 'no_such_person' }, 'no-such-person'],
    ] as const) {
      expect(mayBeSent(it.sending, await nowIn(it, { access }), testHash)).toEqual(no(reason));
    }
    const nobody = await nowIn(it, { person: undefined });
    expect(mayBeSent(it.sending, nobody, testHash)).toEqual(no('no-such-person'));
  });

  it.each([
    ['upstream has older details', { folderVersion: 0 }, 'folder-behind'],
    ['nobody knows which details upstream has', { folderVersion: undefined }, 'folder-behind'],
    ['another mailbox is connected', { mailbox: 'other' }, 'mailbox-changed'],
    ['no mailbox is connected', { mailbox: undefined }, 'mailbox-changed'],
    ['the list is another one', { listVersion: 'list-9' }, 'list-changed'],
    ['a letter is gone', { waiting: [FIRST, SECOND, BY_HAND] }, 'letters-differ'],
    [
      'the one that is set aside is gone',
      { waiting: [FIRST, REMINDER, BY_HAND] },
      'letters-differ',
    ],
    ['the one to send by hand is gone', { waiting: [FIRST, SECOND, REMINDER] }, 'letters-differ'],
    [
      'another letter waits',
      { waiting: [FIRST, SECOND, REMINDER, BY_HAND, letter(5)] },
      'letters-differ',
    ],
    [
      'one letter waits twice',
      { waiting: [FIRST, SECOND, REMINDER, BY_HAND, FIRST] },
      'letters-differ',
    ],
  ] as const)('is no when %s', async (_name, more, reason) => {
    const it = await approvedWorld();
    expect(mayBeSent(it.sending, await nowIn(it, more), testHash)).toEqual(no(reason));
  });

  it('is no while reminders wait for a look that works, but not for other letters', async () => {
    const it = await approvedWorld();
    const waits = await nowIn(it, { remindersWait: true });
    expect(mayBeSent(it.sending, waits, testHash)).toEqual(no('look-failed'));
    const asPart = (kind: 'reminder' | 'final-notice', part: 'send' | 'set-aside' | 'by-hand') => {
      const letters = it.sending.letters.map((each) =>
        each.kind === 'reminder' ? { ...each, kind, part } : each,
      );
      return mayBeSent({ ...it.sending, letters }, waits, testHash);
    };
    expect(asPart('final-notice', 'send')).toEqual(no('look-failed'));
    // The letters differ from those that wait, which is said later.
    expect(asPart('reminder', 'set-aside')).not.toEqual(no('look-failed'));
    expect(asPart('reminder', 'by-hand')).not.toEqual(no('look-failed'));
  });

  it.each(['to', 'subject', 'text', 'brokerName'] as const)(
    'is no when a letter has another "%s"',
    async (field) => {
      const it = await approvedWorld();
      const waiting = [{ ...FIRST, [field]: 'other' }, SECOND, REMINDER, BY_HAND];
      expect(mayBeSent(it.sending, await nowIn(it, { waiting }), testHash)).toEqual(
        no('letters-differ'),
      );
    },
  );

  it('takes a letter for the same whose text the database could not store as it is', () => {
    const odd = letter(1, { text: 'Half a character: \uD83D, and none: \0' });
    const stored = letter(1, { text: 'Half a character: \uFFFD, and none: \uFFFD' });
    expect(fingerprintOf(odd, testHash)).toBe(fingerprintOf(stored, testHash));
    expect(fingerprintOf(odd, testHash)).not.toBe(fingerprintOf(FIRST, testHash));
  });

  it('is no while nobody knows what became of a letter of another send', async () => {
    const it = await approvedWorld();
    const [mine, other] = [{ sendId: it.sending.id }, { sendId: 'other' as typeof it.sending.id }];
    const given = async (inDoubt: SendingNow['inDoubt']): Promise<unknown> =>
      mayBeSent(it.sending, await nowIn(it, { inDoubt }), testHash);
    expect(await given([mine])).toEqual(OK);
    expect(await given([mine, other])).toEqual(no('open-question'));
  });

  it('is no after an admin said "use what is there", although the same letters wait', async () => {
    const it = await approvedWorld();
    const stored = await it.requests.load(zoe);
    await it.requests.save(zoe, stored?.version ?? '', {
      ...{ readAt: NOW, readFrom: undefined, changed: [], removed: [] },
      ...{ waiting: undefined, sent: [] },
      isOtherCopy: true,
    });
    expect(mayBeSent(it.sending, await nowIn(it), testHash)).toEqual(no('list-changed'));
  });

  it('is no for an approval that began before or is over, and between batches for one that did not', async () => {
    const it = await approvedWorld();
    const now = await nowIn(it);
    expect(mayBeSent(begun(it.sending), now, testHash)).toEqual(no('used-up'));
    const between = { ...now, stage: 'between' } as const;
    expect(mayBeSent(it.sending, between, testHash)).toEqual(no('used-up'));
    const over = { ...it.sending, ended: { at: NOW, mayHaveGone: 'none' as const } };
    expect(mayBeSent(over, now, testHash)).toEqual(no('used-up'));
    expect(mayBeSent({ ...over, beganAt: NOW }, between, testHash)).toEqual(no('used-up'));
  });

  it('is no when what is stored of it is not what was saved', async () => {
    const it = await approvedWorld();
    const now = await nowIn(it);
    const [first, ...others] = it.sending.letters;
    if (first === undefined) throw new Error('Expected a letter');
    for (const damaged of [
      { ...it.sending, sendAllTheSame: true },
      { ...it.sending, letters: others },
      { ...it.sending, letters: [{ ...first, part: 'by-hand' as const }, ...others] },
      { ...it.sending, approvedBy: helper.accountId },
    ]) {
      expect(mayBeSent(damaged, now, testHash)).toEqual(no('damaged'));
    }
  });

  it('expects what was set aside to be gone before the first letter, and nothing else', async () => {
    const it = await approvedWorld();
    const at = async (waiting: SendingNow['waiting']): Promise<unknown> => {
      // Setting aside changed the list.
      const now = await nowIn(it, { stage: 'set-aside', listVersion: 'later', waiting });
      return mayBeSent(it.sending, now, testHash);
    };
    expect(await at([FIRST, REMINDER, BY_HAND])).toEqual(OK);
    expect(await at([FIRST, SECOND, REMINDER, BY_HAND])).toEqual(no('letters-differ'));
    expect(await at([FIRST, BY_HAND])).toEqual(no('letters-differ'));
  });

  it('lets a send go on while fewer of its letters wait, and stops it for anything new', async () => {
    const it = await approvedWorld();
    const at = async (more: Partial<SendingNow>): Promise<unknown> => {
      const now = await nowIn(it, { stage: 'between', listVersion: 'later', ...more });
      return mayBeSent(begun(it.sending), now, testHash);
    };
    expect(await at({ waiting: [REMINDER] })).toEqual(OK);
    expect(await at({ waiting: [] })).toEqual(OK);
    expect(await at({ waiting: [REMINDER, letter(5)] })).toEqual(no('letters-differ'));
    expect(await at({ waiting: [{ ...REMINDER, text: 'other' }] })).toEqual(no('letters-differ'));
    await it.people.takeBackConsent(zoe, { by: owner.accountId, at: NOW });
    expect(await at({ waiting: [REMINDER] })).toEqual(no('no-consent'));
  });
});

describe('[review-approve] a reminder that is kept back', () => {
  const AGAIN = letter(5, { followUp: 'reminder', kind: 'reminder' });
  const keptBack: KeptBack = {
    requests: new Map([[AGAIN.ref, { reason: 'left-out', since: NOW }]]),
    damaged: [],
  };
  const ALL = [FIRST, SECOND, REMINDER, BY_HAND];
  const may = async (more: Partial<SendingNow>): Promise<unknown> => {
    const it = await approvedWorld();
    const sending = more.stage === 'between' ? begun(it.sending) : it.sending;
    return mayBeSent(sending, await nowIn(it, { keptBack, ...more }), testHash);
  };

  it('can wait before anything was done, although nobody was shown it, and is not in the yes', async () => {
    const answer = await may({ waiting: [...ALL, AGAIN] });
    expect(answer).toEqual(OK);
    expect((answer as { yes: SendingYes }).yes.letters.map(({ ref }) => ref)).toEqual(
      [FIRST, REMINDER].map(({ ref }) => ref),
    );
    // Any other letter that nobody was shown still stops it.
    for (const other of [letter(5), letter(6, { followUp: 'reminder', kind: 'reminder' })]) {
      expect(await may({ waiting: [...ALL, AGAIN, other] })).toEqual(no('letters-differ'));
    }
  });

  it('has to be gone before the first letter, and between two batches', async () => {
    for (const stage of ['set-aside', 'between'] as const) {
      const waiting = [FIRST, REMINDER, BY_HAND];
      expect(await may({ stage, waiting })).toEqual(OK);
      expect(await may({ stage, waiting: [...waiting, AGAIN] })).toEqual(no('letters-differ'));
    }
  });

  it('does not go when it was approved and is kept back by now', async () => {
    const damaged = { requests: new Map(), damaged: ['reminder_kept_back.request_ref'] };
    for (const stage of ['start', 'set-aside', 'between'] as const) {
      const waiting = stage === 'start' ? ALL : [FIRST, REMINDER, BY_HAND];
      expect(await may({ stage, waiting, keptBack: damaged })).toEqual(no('letters-differ'));
    }
  });

  it('is expected to wait when it is set aside with this very approval', async () => {
    const it = await world();
    const sendId = await it.approved({
      letters: [FIRST, SECOND].map(shown),
      setAside: [shown(REMINDER)],
    });
    const sending = await it.sendings.find(zoe, sendId);
    if (sending === undefined) throw new Error('Expected a send');
    const now = await nowIn(it);
    expect([...now.keptBack.requests.keys()]).toEqual([REMINDER.ref]);
    expect(mayBeSent(sending, now, testHash)).toEqual(OK);
    const waiting = ALL.filter((each) => each !== REMINDER);
    expect(mayBeSent(sending, await nowIn(it, { waiting }), testHash)).toEqual(
      no('letters-differ'),
    );
  });
});

describe('[review-approve] the yes that a send needs to begin', () => {
  it('has exactly the letters that go, as they were looked at, and names the approval', async () => {
    const it = await approvedWorld();
    const waiting = [BY_HAND, { ...FIRST }, REMINDER];
    const answer = mayBeSent(
      it.sending,
      await nowIn(it, { stage: 'set-aside', waiting }),
      testHash,
    );
    if (!answer.ok) throw new Error('Expected a yes');
    const { yes } = answer;
    expect(yes).toMatchObject({
      sendId: it.sending.id,
      fingerprint: it.sending.fingerprint,
      isAnyToSetAside: false,
    });
    const goes = [FIRST, REMINDER].map((each) => ({ ...each, ...shown(each) }));
    expect(yes.letters).toEqual(goes);
    // What happens to the list afterwards does not change what was looked at.
    Object.assign(waiting[1] ?? {}, { text: 'Something else' });
    expect(yes.letters).toEqual(goes);
  });

  it('says when a letter still waits that the person set aside', async () => {
    const it = await approvedWorld();
    const answer = mayBeSent(it.sending, await nowIn(it), testHash);
    expect(answer).toMatchObject({ ok: true, yes: { isAnyToSetAside: true } });
  });

  it('cannot be left out or made by hand', async () => {
    const it = await approvedWorld();
    const answer = mayBeSent(it.sending, await nowIn(it), testHash);
    if (!answer.ok) throw new Error('Expected a yes');
    const { yes } = answer;
    const begin = { jobId: it.sending.jobId, at: NOW, tries: 1, isOneMore: false };
    const right: SendingBegin = { ...begin, yes };
    // @ts-expect-error Without the yes nothing begins.
    const without: SendingBegin = begin;
    // The same fields with other letters are no yes.
    expectTypeOf<Pick<SendingYes, keyof SendingYes>>().not.toExtend<SendingYes>();
    expect([right, without]).toHaveLength(2);
  });
});

describe('[review-approve] the fingerprint of a mailbox', () => {
  it('is another one for another mailbox, account or server, and says nothing about the reading', () => {
    const server = { host: 'smtp.example.org', port: 465, security: 'ssl' } as const;
    const settings = { username: 'zoe@example.org', sending: server };
    const of = (id: string, more: Partial<typeof settings> = {}): string =>
      mailboxFingerprint(id, { ...settings, ...more }, testHash);
    const other = { ...server, host: 'mail.example.org' };
    const all = [
      of('one'),
      of('two'),
      of('one', { username: 'other@example.org' }),
      of('one', { sending: other as unknown as typeof server }),
    ];
    expect(new Set(all).size).toBe(4);
    const reading = { reading: server, mailboxes: ['INBOX'] };
    expect(of('one', reading as Partial<typeof settings>)).toBe(of('one'));
  });

  it('is the one of a stored mailbox, and there is none when its settings cannot be used', () => {
    const { MAIL_SETTINGS, MAILBOX_ID } = sendingWorld;
    const stored = { id: MAILBOX_ID, settings: { ...MAIL_SETTINGS } };
    expect(connectionFingerprint(stored, testHash)).toBe(MAILBOX);
    expect(connectionFingerprint({ ...stored, settings: {} }, testHash)).toBeUndefined();
  });
});
