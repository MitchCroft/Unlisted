import {
  CONSENT_WORDINGS,
  asPersonId,
  asReplyId,
  asRequestRef,
  wordingAsText,
  type Actor,
  type ConsentAnswer,
  type KnownRequest,
  type NewConsent,
  type PeopleAnswer,
  type PersonAnswer,
  type PersonId,
} from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { fakeApp, origin } from '../test-support.js';
import {
  DETAILS,
  NOBODY,
  ZOE,
  admin,
  manager,
  owner,
  stranger,
  viewer,
  world,
  type World,
} from './people-world.test-helper.js';

const at = (path = '', id: PersonId = ZOE): string => `/api/people/${id}${path}`;
const SELF = CONSENT_WORDINGS.self;
const consentBy = (who: Actor, more: Partial<NewConsent> = {}): NewConsent => ({
  givenBy: who.accountId,
  givenAt: new Date('2026-12-01T10:00:00Z'),
  givenFor: 'self',
  wording: wordingAsText(SELF),
  ...more,
});
const moved = { ...DETAILS, country: 'Australia', place: 'australia', city: 'Hobart' };
const agreeTo = (basedOn: number) => ({ wordingId: SELF.id, givenFor: 'self', basedOn });

/** One of each kind of request about a person that exists. */
const REQUESTS = [
  ['looks', 'GET', '', undefined],
  ['reads the consents', 'GET', '/consents', undefined],
  ['saves details', 'PUT', '/details', { basedOn: 1, details: { ...DETAILS, city: 'Leeds' } }],
  ['saves choices', 'PUT', '/choices', { displayName: 'Mum' }],
  ['agrees', 'POST', '/consent', agreeTo(1)],
  ['agrees to an older wording', 'POST', '/consent', { ...agreeTo(1), wordingId: 'self-0' }],
  ['takes the consent back', 'DELETE', '/consent', undefined],
] as const;

describe('[isolation-rule-2] who gets to a person', () => {
  it.each(REQUESTS)('a stranger who %s gets what nobody at all gets', async (...request) => {
    const [, method, path, body] = request;
    const it = await world();
    await it.addPerson(ZOE, { consent: consentBy(owner) });
    const before = await it.people.find(ZOE);
    for (const who of [stranger, admin]) {
      const theirs = await it.ask(who, method, at(path), body);
      const nobodys = await it.ask(who, method, at(path, NOBODY), body);
      expect(theirs.statusCode).toBe(404);
      expect(theirs.json()).toEqual(nobodys.json());
      expect(theirs.body).not.toMatch(/zoe|york/i);
    }
    expect(await it.people.find(ZOE)).toEqual(before);
    expect(it.jobRepository.queued).toEqual([]);
    expect(it.written()).toEqual([]);
  });

  it.each(REQUESTS)(
    'somebody who %s just when the person is gone gets the same as for nobody',
    async (_name, method, path, body) => {
      const it = await world();
      await it.addPerson(ZOE, { consent: consentBy(owner) });
      const nobodys = await it.ask(owner, method, at(path, NOBODY), body);
      // The access check in front still finds them, and the next look does not.
      const owners = [owner.accountId];
      it.people.findOwner = () => Promise.resolve(owners.pop());
      const response = await it.ask(owner, method, at(path), body);
      expect(owners).toEqual([]);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(nobodys.json());
      expect(it.written()).toEqual([]);
    },
  );

  it.each(REQUESTS)(
    'a helper who %s just when it is no longer shared gets the same as for nobody',
    async (_name, method, path, body) => {
      const it = await world();
      await it.addPerson(ZOE, { consent: consentBy(owner) });
      const nobodys = await it.ask(manager, method, at(path, NOBODY), body);
      const grants = [{ right: 'manage', permissions: ['take-back-consent'] }] as const;
      let looks = 0;
      it.people.findGrant = () => Promise.resolve(grants[looks++]);
      const response = await it.ask(manager, method, at(path), body);
      expect(looks).toBeGreaterThan(1);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(nobodys.json());
      expect(it.written()).toEqual([]);
    },
  );

  it.each(REQUESTS.filter(([, method]) => method !== 'GET'))(
    'a viewer who %s is refused',
    async (_name, method, path, body) => {
      const it = await world();
      await it.addPerson(ZOE, { consent: consentBy(owner) });
      const before = await it.people.find(ZOE);
      expect((await it.ask(viewer, method, at(path), body)).statusCode).toBe(403);
      expect(await it.people.find(ZOE)).toEqual(before);
      expect(it.written()).toEqual([]);
    },
  );

  it('lists only the people of whoever asks, with what each may do', async () => {
    const it = await world();
    await it.addPerson();
    const listed = async (who: Actor) =>
      (await it.ask(who, 'GET', '/api/people')).json<PeopleAnswer>();
    expect(await listed(owner)).toEqual({
      people: [
        {
          id: ZOE,
          displayName: 'Zoe',
          mayDo: 'everything',
          setUp: 'consent',
          hasConsent: false,
          givenFor: undefined,
          needsYou: 0,
        },
      ],
      unreadable: [],
    });
    expect((await listed(manager)).people).toMatchObject([{ id: ZOE, mayDo: 'manage' }]);
    expect((await listed(viewer)).people).toMatchObject([{ id: ZOE, mayDo: 'view' }]);
    for (const who of [stranger, admin]) {
      expect(await listed(who)).toEqual({ people: [], unreadable: [] });
    }
  });

  it('lets only the owner agree and choose more companies', async () => {
    const it = await world();
    await it.addPerson();
    for (const [method, path, body] of [
      ['POST', '/consent', agreeTo(1)],
      ['POST', '/consent', { ...agreeTo(1), wordingId: 'self-0' }],
      ['PUT', '/choices', { startingSet: 'all' }],
    ] as const) {
      const response = await it.ask(manager, method, at(path), body);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ reason: 'only-the-owner', details: {} });
    }
    expect(await it.people.find(ZOE)).toMatchObject({
      consent: undefined,
      startingSet: 'people-search',
    });
  });

  it('lets a helper with that permission take the consent back, and nothing else', async () => {
    const it = await world();
    await it.addPerson(ZOE, { consent: consentBy(owner) });
    it.people.grant(ZOE, viewer.accountId, 'view', ['take-back-consent']);
    const response = await it.ask(viewer, 'DELETE', at('/consent'));
    expect(response.json()).toMatchObject({ hasConsent: false, detailsVersion: 2, mayDo: 'view' });
    expect(it.written()).toMatchObject([
      { action: 'consent-taken-back', accountId: viewer.accountId },
    ]);
  });

  it('needs somebody who is signed in, and a page of the app', async () => {
    const { app } = fakeApp();
    for (const url of ['/api/people', '/api/places', '/api/consent-wording?givenFor=self']) {
      expect((await app.inject({ url })).statusCode).toBe(401);
    }
    const it = await world();
    await it.addPerson();
    for (const headers of [{ origin: 'https://evil.example.org' }, { 'x-csrf-token': 'other' }]) {
      const body = { displayName: 'Mum' };
      expect((await it.ask(owner, 'PUT', at('/choices'), body, headers)).statusCode).toBe(403);
      const added = { displayName: 'Ben', details: { ...DETAILS, name: 'Ben Example' } };
      expect((await it.ask(owner, 'POST', '/api/people', added, headers)).statusCode).toBe(403);
    }
    expect(origin).not.toContain('evil');
    expect((await it.people.listFor(owner.accountId)).ids).toEqual([ZOE]);
    expect(await it.people.find(ZOE)).toMatchObject({ displayName: 'Zoe' });
  });
});

describe('[http-messages] the answer about a person', () => {
  it('has what the pages show, and nothing else', async () => {
    const it = await world();
    await it.addPerson(ZOE, { consent: consentBy(owner) });
    const response = await it.ask(viewer, 'GET', at());
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      id: ZOE,
      displayName: 'Zoe',
      mayDo: 'view',
      setUp: 'mailbox',
      hasConsent: true,
      givenFor: 'self',
      needsYou: 0,
      details: DETAILS,
      detailsVersion: 1,
      wordingId: 'self-1',
      startingSet: 'people-search',
      workContacts: false,
      hasLetters: true,
      replyTexts: 'read-by-the-app',
      textsKeptFor: 365,
    } satisfies PersonAnswer);
  });

  it('[consent] names no wording for one that is not the newest, and says that it counts', async () => {
    const it = await world();
    const wording = 'An older text that somebody agreed to.';
    await it.addPerson(ZOE, { consent: consentBy(owner, { wording }) });
    const person = (await it.ask(owner, 'GET', at())).json<PersonAnswer>();
    // For now it still counts. Whether it should is for the owner of the project to decide.
    expect(person).toMatchObject({ hasConsent: true, givenFor: 'self' });
    expect(person.wordingId).toBeUndefined();
    // Agreeing to the newest one is possible without a change of the details.
    const agreed = await it.ask(owner, 'POST', at('/consent'), agreeTo(1));
    expect(agreed.json()).toMatchObject({ hasConsent: true, wordingId: 'self-1' });
  });

  it('knows whose requests they were when no consent counts any more', async () => {
    const it = await world();
    await it.addPerson(ZOE, { consent: consentBy(owner, { givenFor: 'guardian' }) });
    await it.ask(owner, 'DELETE', at('/consent'));
    const person = (await it.ask(owner, 'GET', at())).json<PersonAnswer>();
    expect(person).toMatchObject({ hasConsent: false, givenFor: 'guardian', setUp: 'consent' });
    expect(person.wordingId).toBeUndefined();
  });

  it('counts each request that waits for somebody once, also for a reply to read', async () => {
    const it = await world();
    await it.addPerson();
    const request = (name: string, state: string): KnownRequest => ({
      ref: asRequestRef(`req-0000000${name}`),
      brokerKey: name,
      brokerName: `Broker ${name}`,
      ownPhoneCompany: false,
      state,
      via: 'email',
      law: 'uk_gdpr',
      reminderAfterDays: 30,
      answer: 'not_sent',
      reminder: 'not_written',
      byHandOnly: false,
      log: [],
      sendRefused: false,
    });
    await it.requests.save(ZOE, '', {
      readAt: new Date(),
      readFrom: undefined,
      changed: [
        request('1', 'draft'),
        request('2', 'sent'),
        request('3', 'sent'),
        request('4', 'done'),
      ],
      removed: [],
      waiting: undefined,
      sent: [],
    });
    const reply = (name: string, kind: string) => ({
      mailId: `<${name}-${kind}@example.org>`,
      reply: {
        id: asReplyId(`reply-${name}-${kind}`),
        ref: asRequestRef(`req-0000000${name}`),
        receivedAt: new Date(0),
        storedAt: new Date(0),
        kind,
        content: undefined,
      },
    });
    await it.replies.add(ZOE, [
      // The first request waits already, and the third one has an answer that upstream understood.
      reply('1', 'unclear'),
      reply('2', 'unclear'),
      reply('2', 'open_link'),
      reply('3', 'received'),
    ]);
    expect((await it.ask(viewer, 'GET', at())).json()).toMatchObject({ needsYou: 2 });
    expect((await it.ask(viewer, 'GET', '/api/people')).json()).toMatchObject({
      people: [{ needsYou: 2 }],
    });
    // Nobody can say what this one asks for, so somebody has to look, until they have.
    it.replies.damage(asReplyId('reply-3-received'));
    expect((await it.ask(viewer, 'GET', at())).json()).toMatchObject({ needsYou: 3 });
    await it.replies.markRead(ZOE, asReplyId('reply-3-received'), new Date(0));
    expect((await it.ask(viewer, 'GET', at())).json()).toMatchObject({ needsYou: 2 });
  });

  it('says when the text of replies is not wanted', async () => {
    const it = await world();
    await it.addPerson();
    await it.replies.chooseReplyTexts(ZOE, 'nothing', 0);
    await it.replies.chooseKeptFor(ZOE, 'until-deleted', new Date(), 0);
    expect((await it.ask(owner, 'GET', at())).json()).toMatchObject({
      ...{ replyTexts: 'nothing', textsKeptFor: 'until-deleted' },
    });
  });
});

describe('[onboarding] somebody new', () => {
  const body = { displayName: 'Mum', details: DETAILS };

  it('is saved with a folder, and the job that hands the details over waits', async () => {
    const it = await world();
    const response = await it.ask(owner, 'POST', '/api/people', body);
    expect(response.statusCode).toBe(200);
    const { person, ...told } = response.json<{ person: PersonAnswer }>();
    expect(person).toMatchObject({
      displayName: 'Mum',
      details: DETAILS,
      detailsVersion: 1,
      hasConsent: false,
      setUp: 'consent',
      startingSet: 'people-search',
      workContacts: false,
    });
    expect(told).toEqual({ mustAgreeAgain: false, backToFewest: [] });
    const id = asPersonId(person.id);
    expect(await it.folders.open(id)).toContain(id);
    expect(it.jobRepository.queued).toMatchObject([
      { personId: id, kind: 'update_profile', arguments: {}, requestedBy: owner.accountId },
    ]);
  });

  // #48
  it.each([
    ['china', 'China'],
    ['hong_kong', 'Hong Kong'],
    ['macao', 'Macao'],
    ['taiwan', 'Taiwan'],
  ])(
    'who lives in %s is saved, starts no job, and gets to know that there are no letters yet',
    async (place, country) => {
      const it = await world();
      const details = { ...DETAILS, place, country };
      const added = await it.ask(owner, 'POST', '/api/people', { ...body, details });
      expect(added.statusCode).toBe(200);
      const { person } = added.json<{ person: PersonAnswer }>();
      expect(person).toMatchObject({ details, hasLetters: false });
      expect(await it.people.find(asPersonId(person.id))).toMatchObject({ profile: details });
      const change = { basedOn: 1, details: { ...details, city: 'Elsewhere' } };
      const saved = await it.ask(owner, 'PUT', at('/details', asPersonId(person.id)), change);
      expect(saved.json()).toMatchObject({ person: { detailsVersion: 2, hasLetters: false } });
      expect(it.jobRepository.queued).toEqual([]);
    },
  );

  it('is asked about a place that nobody can check, and saved after the yes', async () => {
    const it = await world();
    const details = { ...DETAILS, country: 'Elsewhere Land', place: 'other' };
    const asked = await it.ask(owner, 'POST', '/api/people', { ...body, details });
    expect(asked.statusCode).toBe(409);
    expect(asked.json()).toMatchObject({
      reason: 'confirm-place',
      details: { unclear: 'country' },
    });
    expect((await it.people.listFor(owner.accountId)).ids).toEqual([]);
    const yes = { ...body, details, placeConfirmed: true };
    expect((await it.ask(owner, 'POST', '/api/people', yes)).statusCode).toBe(200);
  });

  it('is told which fields are wrong, by the names that were sent', async () => {
    const it = await world();
    const wrong = { displayName: '', details: { ...DETAILS, email: 'zoe at home', city: '' } };
    const response = await it.ask(owner, 'POST', '/api/people', wrong);
    expect(response.statusCode).toBe(400);
    const { problems } = response.json<{ problems: { field: string }[] }>();
    expect(problems.map(({ field }) => field).sort()).toEqual([
      'details.city',
      'details.email',
      'displayName',
    ]);
    expect(response.body).not.toContain('zoe at home');
  });

  it('is not added a second time', async () => {
    const it = await world();
    await it.addPerson();
    const response = await it.ask(owner, 'POST', '/api/people', body);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ reason: 'already-added', details: { id: ZOE } });
    // Somebody else may have the same person, and is not told of this one.
    const theirs = await it.ask(stranger, 'POST', '/api/people', body);
    expect(theirs.statusCode).toBe(200);
    expect(theirs.body).not.toContain(ZOE);
  });

  it('is not there without a folder, and can be added again once there is one', async () => {
    const it = await world();
    it.folders.mounted = false;
    const failed = await it.ask(owner, 'POST', '/api/people', body);
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toEqual({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'The folder for this person could not be made, so adding them did not work',
      problemCode: 'DISK-02',
    });
    expect(it.jobRepository.queued).toEqual([]);
    expect(it.logger.entries).toMatchObject([
      { level: 'error', fields: { problem: 'no-data', problemCode: 'DISK-02' } },
    ]);
    it.folders.mounted = true;
    expect((await it.ask(owner, 'POST', '/api/people', body)).statusCode).toBe(200);
    expect(it.jobRepository.queued).toHaveLength(1);
  });

  it('gets the folder that a crash has left out, and the job that goes with it', async () => {
    const it = await world();
    await it.people.add({
      id: ZOE,
      owner: owner.accountId,
      displayName: 'Zoe',
      startingSet: 'people-search',
      workContacts: false,
      reviewMode: 'every_batch',
      profile: DETAILS,
      consent: undefined,
    });
    const response = await it.ask(owner, 'POST', '/api/people', body);
    expect(response.json()).toMatchObject({ reason: 'already-added' });
    expect(await it.folders.open(ZOE)).toContain(ZOE);
    expect(it.jobRepository.queued).toMatchObject([{ personId: ZOE, kind: 'update_profile' }]);
  });
});

describe('[people] saving the details', () => {
  const save = (it: World, basedOn: number, details: object, who = owner) =>
    it.ask(who, 'PUT', at('/details'), { basedOn, details });
  const leeds = { ...DETAILS, city: 'Leeds' };

  it('ends the consent, says so, and hands the details over', async () => {
    const it = await world();
    await it.addPerson(ZOE, { consent: consentBy(owner) });
    const response = await save(it, 1, leeds, manager);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      person: {
        details: leeds,
        detailsVersion: 2,
        hasConsent: false,
        givenFor: 'self',
        mayDo: 'manage',
      },
      mustAgreeAgain: true,
      backToFewest: [],
    });
    expect(it.jobRepository.queued).toMatchObject([
      { personId: ZOE, kind: 'update_profile', requestedBy: manager.accountId },
    ]);
  });

  it('says which choices went back after a move', async () => {
    const it = await world();
    await it.addPerson(ZOE, { startingSet: 'all', workContacts: true });
    expect((await save(it, 1, moved)).json()).toMatchObject({
      person: { startingSet: 'people-search', workContacts: false },
      backToFewest: ['startingSet', 'workContacts'],
    });
  });

  it('lets one of two at the same moment through, and starts one job', async () => {
    const it = await world();
    await it.addPerson();
    const both = await Promise.all([
      save(it, 1, leeds),
      save(it, 1, { ...DETAILS, city: 'Hull' }, manager),
    ]);
    const answers = both.map((response) => [
      response.statusCode,
      response.json<{ reason?: string }>().reason,
    ]);
    expect(answers.sort()).toEqual([
      [200, undefined],
      [409, 'changed-since'],
    ]);
    expect(it.jobRepository.queued).toHaveLength(1);
    expect(it.written()).toMatchObject([{ action: 'profile-changed' }]);
  });

  it('puts another job behind the one that runs, which may have the details from before', async () => {
    const it = await world();
    await it.addPerson();
    await save(it, 1, leeds);
    const claim = { mark: 'made-up', startedAt: new Date(), except: [] };
    expect(await it.jobRepository.claimNext(claim)).toMatchObject({ kind: 'update_profile' });
    await save(it, 2, { ...DETAILS, city: 'Hull' });
    expect(it.jobRepository.queued).toHaveLength(2);
  });

  it('starts no job for details that the folder has already, and one for new ones', async () => {
    const it = await world();
    await it.addPerson();
    await it.folderDetails.noteVersion(ZOE, 1);
    expect((await save(it, 1, DETAILS)).statusCode).toBe(200);
    expect(it.jobRepository.queued).toEqual([]);
    // The most common case: the folder has the details from before.
    expect((await save(it, 1, leeds)).statusCode).toBe(200);
    expect(it.jobRepository.queued).toMatchObject([{ personId: ZOE, kind: 'update_profile' }]);
  });

  it('starts a job when the same details are saved again and the folder has none', async () => {
    const it = await world();
    await it.addPerson();
    // The job before this one failed. Saving again is what somebody does then.
    await it.folderDetails.noteVersion(ZOE, undefined);
    expect((await save(it, 1, DETAILS)).statusCode).toBe(200);
    expect(it.jobRepository.queued).toHaveLength(1);
    expect(it.written()).toEqual([]);
  });

  it('starts no job for somebody whose folder is missing, because it would fail', async () => {
    const it = await world();
    await it.people.add({
      id: ZOE,
      owner: owner.accountId,
      displayName: 'Zoe',
      startingSet: 'people-search',
      workContacts: false,
      reviewMode: 'every_batch',
      profile: DETAILS,
      consent: undefined,
    });
    expect((await save(it, 1, leeds)).statusCode).toBe(200);
    expect(it.jobRepository.queued).toEqual([]);
    expect(it.logger.entries).toMatchObject([{ level: 'warn', fields: { personId: ZOE } }]);
  });

  it('enters somebody anew whose record is damaged', async () => {
    const it = await world();
    await it.addPerson(ZOE, { startingSet: 'all', consent: consentBy(owner) });
    it.people.makeUnreadable(ZOE);
    expect((await it.ask(owner, 'GET', '/api/people')).json()).toEqual({
      people: [],
      unreadable: [ZOE],
    });
    for (const [method, path, body] of [
      ['GET', '', undefined],
      ['PUT', '/choices', { displayName: 'Mum' }],
      ['POST', '/consent', agreeTo(1)],
      ['DELETE', '/consent', undefined],
    ] as const) {
      const response = await it.ask(owner, method, at(path), body);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ reason: 'unreadable', details: {} });
    }
    const repaired = await save(it, 0, DETAILS);
    expect(repaired.json()).toMatchObject({
      person: { hasConsent: false, startingSet: 'people-search', detailsVersion: 2 },
      mustAgreeAgain: true,
    });
    expect(it.jobRepository.queued).toHaveLength(1);
  });

  it('refuses to make two people the same, and names the other one only to the owner', async () => {
    const it = await world();
    await it.addPerson();
    const ben = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a02');
    await it.addPerson(ben, { profile: { ...DETAILS, name: 'Ben Example' } });
    const url = at('/details', ben);
    const same = { basedOn: 1, details: DETAILS };
    expect((await it.ask(owner, 'PUT', url, same)).json()).toMatchObject({
      reason: 'already-added',
      details: { id: ZOE },
    });
    expect((await it.ask(manager, 'PUT', url, same)).body).not.toContain(ZOE);
  });

  it('is done although the job cannot be queued, and the log says so', async () => {
    const it = await world();
    await it.addPerson();
    it.jobRepository.add = () => Promise.reject(new Error('insert zoe@example.org'));
    expect((await save(it, 1, leeds)).statusCode).toBe(200);
    expect(it.logger.entries).toMatchObject([
      { level: 'error', fields: { error: 'Error', personId: ZOE } },
    ]);
    expect(it.logger.contains('example.org')).toBe(false);
  });

  it('goes on when so many were saved that no more jobs can start', async () => {
    const it = await world();
    await it.addPerson();
    for (let version = 1; version <= 14; version += 1) {
      const details = { ...DETAILS, city: `Town ${String(version)}` };
      expect((await save(it, version, details)).statusCode).toBe(200);
    }
    expect(it.jobRepository.queued).toHaveLength(12);
    expect(it.logger.entries).toMatchObject([{ level: 'info' }, { level: 'info' }]);
  });
});

describe('[consent] more companies', () => {
  const choose = (it: World, body: object, who = owner) => it.ask(who, 'PUT', at('/choices'), body);
  const question = (settings: readonly string[], companies: number, basedOn = 1) => ({
    statusCode: 409,
    reason: 'confirm-more-companies',
    details: { settings, companies, basedOn },
  });
  const yes = { settings: ['startingSet'], companies: 714, basedOn: 1 };

  it('need a yes to the number that the server has counted, which is written down', async () => {
    const it = await world();
    await it.addPerson(ZOE, { consent: consentBy(owner) });
    const asked = await choose(it, { startingSet: 'all' });
    expect(asked.json()).toMatchObject(question(['startingSet'], 714));
    // Another number than the one here is no yes to this one.
    const other = { startingSet: 'all', moreCompanies: { ...yes, companies: 713 } };
    expect((await choose(it, other)).json()).toMatchObject(question(['startingSet'], 714));
    const part = { startingSet: 'all', moreCompanies: { ...yes, settings: ['workContacts'] } };
    expect((await choose(it, part)).json()).toMatchObject(question(['startingSet'], 714));
    expect(await it.people.find(ZOE)).toMatchObject({ startingSet: 'people-search' });
    expect(it.written()).toEqual([]);

    const saved = await choose(it, { startingSet: 'all', moreCompanies: yes });
    expect(saved.json()).toMatchObject({
      person: { startingSet: 'all', hasConsent: true },
      mustAgreeAgain: false,
      backToFewest: [],
    });
    expect(it.written()).toMatchObject([
      {
        action: 'more-companies-agreed',
        accountId: owner.accountId,
        details: { startingSet: 'all', workContacts: false, companies: 714 },
      },
    ]);
  });

  it('are counted from both choices, as they are and as they will be', async () => {
    const it = await world();
    await it.addPerson(ZOE, { workContacts: true });
    const both = await choose(it, { startingSet: 'all' });
    expect(both.json()).toMatchObject(question(['startingSet'], 722));
    const one = { startingSet: 'all', workContacts: false };
    expect((await choose(it, one)).json()).toMatchObject(question(['startingSet'], 714));
  });

  it('need a yes also when there are none for now', async () => {
    const it = await world();
    await it.addPerson();
    const asked = await choose(it, { workContacts: true });
    expect(asked.json()).toMatchObject(question(['workContacts'], 0));
  });

  it('take no yes that was for other details', async () => {
    const it = await world();
    await it.addPerson();
    await it.ask(owner, 'PUT', at('/details'), { basedOn: 1, details: moved });
    const late = await choose(it, { startingSet: 'all', moreCompanies: yes });
    expect(late.json()).toMatchObject({ statusCode: 409, reason: 'changed-since' });
    // The same number says nothing about it.
    await it.ask(owner, 'PUT', at('/details'), { basedOn: 2, details: DETAILS });
    const same = await choose(it, { startingSet: 'all', moreCompanies: yes });
    expect(same.json()).toMatchObject({ statusCode: 409, reason: 'changed-since' });
    expect(await it.people.find(ZOE)).toMatchObject({ startingSet: 'people-search' });
  });

  it('take no yes when another choice is saved at the same moment, because it changes the number', async () => {
    const it = await world();
    await it.addPerson();
    const save = it.people.changeSettings.bind(it.people);
    it.people.changeSettings = async (...change) => {
      await save(ZOE, { workContacts: true });
      return save(...change);
    };
    const late = await choose(it, { startingSet: 'all', moreCompanies: yes });
    expect(late.json()).toMatchObject({ statusCode: 409, reason: 'changed-since' });
    const now = { startingSet: 'people-search', workContacts: true };
    expect(await it.people.find(ZOE)).toMatchObject(now);
    expect(it.written()).toEqual([]);
  });

  /** Does something right before the choices are read for the last time. */
  const beforeTheSave = (it: World, act: () => Promise<unknown>) => {
    const find = it.people.find.bind(it.people);
    let looks = 0;
    it.people.find = async (id) => {
      looks += 1;
      if (looks === 4) await act();
      return find(id);
    };
  };

  it('are asked about again when somebody goes back to fewer right before the save', async () => {
    const it = await world();
    await it.addPerson(ZOE, { startingSet: 'all' });
    beforeTheSave(it, () => it.people.changeSettings(ZOE, { startingSet: 'people-search' }));
    const both = { startingSet: 'all', workContacts: true };
    const asked = await choose(it, {
      ...both,
      moreCompanies: { ...yes, settings: ['workContacts'], companies: 8 },
    });
    expect(asked.json()).toMatchObject(question(['startingSet', 'workContacts'], 722));
    expect(await it.people.find(ZOE)).toMatchObject({
      startingSet: 'people-search',
      workContacts: false,
    });
  });

  it('can become fewer again without a yes, also by a helper', async () => {
    const it = await world();
    await it.addPerson(ZOE, { startingSet: 'all', workContacts: true });
    const fewer = { startingSet: 'people-search', workContacts: false };
    expect((await choose(it, fewer, manager)).json()).toMatchObject({ person: fewer });
  });

  it('are not counted for a place that the app does not know any more', async () => {
    const it = await world();
    await it.addPerson(ZOE, { profile: { ...DETAILS, place: 'atlantis' } });
    const response = await choose(it, {
      startingSet: 'all',
      moreCompanies: { ...yes, companies: 0 },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ problems: [{ field: 'details.place' }] });
    expect(await it.people.find(ZOE)).toMatchObject({ startingSet: 'people-search' });
  });

  it('are nothing that a new name asks about', async () => {
    const it = await world();
    await it.addPerson();
    expect((await choose(it, { displayName: 'Mum' })).json()).toMatchObject({
      person: { displayName: 'Mum' },
    });
    const empty = await choose(it, { displayName: ' ' });
    expect(empty.json()).toMatchObject({ statusCode: 400, problems: [{ field: 'displayName' }] });
    expect(it.jobRepository.queued).toEqual([]);
  });
});

describe('[consent] agreeing', () => {
  it('shows the wording, and stores the text of the server', async () => {
    const it = await world();
    await it.addPerson();
    for (const givenFor of ['self', 'guardian'] as const) {
      const shown = await it.ask(viewer, 'GET', `/api/consent-wording?givenFor=${givenFor}`);
      expect(shown.json()).toEqual(CONSENT_WORDINGS[givenFor]);
    }
    const body = { wordingId: CONSENT_WORDINGS.guardian.id, givenFor: 'guardian', basedOn: 1 };
    const agreed = await it.ask(owner, 'POST', at('/consent'), body);
    expect(agreed.statusCode).toBe(200);
    expect(agreed.json()).toMatchObject({
      hasConsent: true,
      givenFor: 'guardian',
      wordingId: 'guardian-1',
      setUp: 'mailbox',
    });
    expect((await it.people.find(ZOE))?.consent).toEqual({
      givenBy: owner.accountId,
      givenAt: it.clock.now(),
      givenFor: 'guardian',
      wording: wordingAsText(CONSENT_WORDINGS.guardian),
      profileVersion: 1,
    });
  });

  it('is refused for any other text, and for details that have changed', async () => {
    const it = await world();
    await it.addPerson();
    const refused = async (body: object) =>
      (await it.ask(owner, 'POST', at('/consent'), body)).json<{ reason?: string }>().reason;
    expect(await refused({ ...agreeTo(1), wordingId: 'self-0' })).toBe('wording-changed');
    // The text for a child is not the one for oneself.
    expect(await refused({ ...agreeTo(1), givenFor: 'guardian' })).toBe('wording-changed');
    expect(await refused(agreeTo(2))).toBe('changed-since');
    const text = { ...agreeTo(1), wording: 'Whatever I like' };
    expect((await it.ask(owner, 'POST', at('/consent'), text)).statusCode).toBe(400);
    expect(await it.people.listConsents(ZOE)).toEqual([]);
    expect(it.written()).toEqual([]);
  });

  it('is in the history with names, newest first, also after it was taken back', async () => {
    const it = await world();
    const gone = consentBy(stranger, { wording: 'An older text.' });
    await it.addPerson(ZOE, { consent: gone });
    await it.ask(owner, 'DELETE', at('/consent'));
    await it.ask(owner, 'POST', at('/consent'), agreeTo(2));
    const response = await it.ask(viewer, 'GET', at('/consents'));
    const now = it.clock.now().toISOString();
    expect(response.json<{ consents: ConsentAnswer[] }>()).toEqual({
      consents: [
        {
          givenBy: 'Olga Example',
          givenAt: now,
          givenFor: 'self',
          wording: wordingAsText(SELF),
        },
        {
          // This account is not there any more.
          givenAt: '2026-12-01T10:00:00.000Z',
          givenFor: 'self',
          wording: 'An older text.',
          takenBack: { by: 'Olga Example', at: now },
        },
      ],
    });
  });
});

describe('[onboarding] the places', () => {
  it('are the ones that upstream knows, with what the pages say about them', async () => {
    const it = await world();
    const { places, countries, regions } = (await it.ask(stranger, 'GET', '/api/places')).json<{
      places: { place: string }[];
      countries: unknown[];
      regions: unknown[];
    }>();
    expect(places).toHaveLength(84);
    expect(countries.length).toBeGreaterThan(150);
    expect(regions.length).toBeGreaterThan(50);
    expect(places.find(({ place }) => place === 'uk')).toEqual({
      place: 'uk',
      name: 'United Kingdom',
      countries: ['GB'],
      hasLetters: true,
      law: {
        name: expect.stringContaining('UK') as unknown,
        regulator: "the Information Commission's Office (ICO)",
        complain: expect.any(String) as unknown,
      },
      reminderAfterDays: 30,
      localCompanies: { byEmail: 38, byForm: 3 },
      companies: { peopleSearch: 44, all: 758, allWithWorkContacts: 766 },
    });
    // Its law has not started, so nobody is told of it.
    expect(places.find(({ place }) => place === 'paraguay')).not.toHaveProperty('law');
    expect(places.find(({ place }) => place === 'macao')).toMatchObject({ hasLetters: false });
  });
});

describe('[errors] what is not said', () => {
  const TYPED = /zoe|york|leeds|mum|example\.org/i;

  it('[audit-trail] writes down that something was changed, and nothing of it', async () => {
    const it = await world();
    await it.addPerson();
    const leeds = { basedOn: 1, details: { ...DETAILS, city: 'Leeds' } };
    await it.ask(owner, 'PUT', at('/details'), leeds);
    await it.ask(owner, 'PUT', at('/choices'), { displayName: 'Mum' });
    await it.ask(owner, 'POST', at('/consent'), agreeTo(2));
    await it.ask(owner, 'DELETE', at('/consent'));
    const added = { displayName: 'Mum', details: { ...DETAILS, name: 'Mum Example' } };
    await it.ask(owner, 'POST', '/api/people', added);
    const entries = it.written();
    expect(entries.map(({ action }) => action)).toEqual([
      'profile-changed',
      'consent-given',
      'consent-taken-back',
      'person-added',
    ]);
    expect(JSON.stringify(entries)).not.toMatch(TYPED);
    expect(JSON.stringify(it.logger.entries)).not.toMatch(TYPED);
  });

  it('[isolation-rule-6] keeps what was typed out of errors and the log', async () => {
    const it = await world();
    await it.addPerson();
    const responses = [
      await it.ask(owner, 'PUT', at('/details'), {
        basedOn: 0,
        details: { ...DETAILS, city: 'Leeds' },
      }),
      await it.ask(owner, 'PUT', at('/details'), { basedOn: 1, details: { ...DETAILS, name: 1 } }),
      await it.ask(owner, 'PUT', at('/details'), {
        basedOn: 1,
        details: { ...DETAILS, email: 'zoe', region: 'x\ny' },
      }),
    ];
    it.people.changeProfile = () => Promise.reject(new Error('update person set city = Leeds'));
    responses.push(
      await it.ask(owner, 'PUT', at('/details'), {
        basedOn: 1,
        details: { ...DETAILS, city: 'Leeds' },
      }),
    );
    expect(responses.map(({ statusCode }) => statusCode)).toEqual([409, 400, 400, 500]);
    // A hint about an address names one that nobody typed.
    for (const { body } of responses) expect(body).not.toMatch(/zoe|york|leeds/i);
    expect(it.logger.entries).not.toEqual([]);
    expect(JSON.stringify(it.logger.entries)).not.toMatch(TYPED);
  });

  it('takes no more than somebody can type', async () => {
    const it = await world();
    await it.addPerson();
    const otherEmails = Array.from({ length: 50 }, () => 'x'.repeat(1000));
    const large = { basedOn: 1, details: { ...DETAILS, otherEmails } };
    expect((await it.ask(owner, 'PUT', at('/details'), large)).statusCode).toBe(413);
    const added = { displayName: 'Zoe', details: large.details };
    expect((await it.ask(owner, 'POST', '/api/people', added)).statusCode).toBe(413);
  });
});
