import {
  asAccountId,
  asPersonId,
  type Actor,
  type PeopleOnHold,
  type PersonOnHold,
  type UseResult,
} from '@unlisted/core';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { as, fakeAdapters, fakeApp, signedInByHeader } from '../test-support.js';

/** All data is synthetic. */
const admin: Actor = { accountId: asAccountId('admin'), role: 'admin' };
const owner: Actor = { accountId: asAccountId('owner'), role: 'user' };
const ANN = asPersonId('3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b');
const LIST = '/api/admin/on-hold';
const USE = `${LIST}/${ANN}/use`;

const held: PersonOnHold = {
  id: ANN,
  name: 'Ann Example',
  why: 'older',
  since: new Date('2026-12-31T08:00:00Z'),
  place: `/data/people/${ANN}`,
  lastEntryOn: '2026-12-01',
  fingerprint: 'f1',
};

/** The real app, with somebody on hold and this answer to the button. */
function world(result: UseResult = { ok: true }, people: readonly PersonOnHold[] = [held]) {
  const onHold = {
    list: vi.fn<PeopleOnHold['list']>(() => Promise.resolve({ ok: true, people })),
    useWhatIsThere: vi.fn<PeopleOnHold['useWhatIsThere']>(() => Promise.resolve(result)),
  };
  const container = compose(fakeApp().container.config, {
    ...fakeAdapters(),
    actorSource: signedInByHeader([admin, owner]),
  });
  const app = buildApp(container, { onHold: onHold as unknown as PeopleOnHold });
  const use = (body: object, who = admin) =>
    app.inject({ method: 'POST', url: USE, headers: as(who), payload: body });
  return { app, onHold, use };
}

describe('[isolation-rule-7] the routes of the page "On hold"', () => {
  it('give an admin what the page shows, and nothing else that comes to be there', async () => {
    const more = { ...held, company: 'Pellworth Contacts' };
    const nothingKnown: PersonOnHold = {
      ...{ id: ANN, name: undefined, why: 'lost', since: undefined, place: '/data' },
      ...{ lastEntryOn: undefined, fingerprint: undefined },
    };
    const { app } = world({ ok: true }, [more, nothingKnown]);
    const response = await app.inject({ method: 'GET', url: LIST, headers: as(admin) });
    expect(response.json()).toEqual({
      people: [
        {
          id: ANN,
          name: 'Ann Example',
          why: 'older',
          since: '2026-12-31T08:00:00.000Z',
          folder: `/data/people/${ANN}`,
          lastEntryOn: '2026-12-01',
          fingerprint: 'f1',
        },
        { id: ANN, why: 'lost', folder: '/data' },
      ],
    });
  });

  it('are for admins only', async () => {
    const { app, onHold, use } = world();
    const list = await app.inject({ method: 'GET', url: LIST, headers: as(owner) });
    expect([list.statusCode, (await use({ fingerprint: 'f1' }, owner)).statusCode]).toEqual([
      403, 403,
    ]);
    expect(onHold.list).not.toHaveBeenCalled();
    expect(onHold.useWhatIsThere).not.toHaveBeenCalled();
  });

  it('pass on what was on the page', async () => {
    const { onHold, use } = world();
    expect((await use({ fingerprint: 'f1' })).statusCode).toBe(204);
    expect((await use({ fromNothing: true })).statusCode).toBe(204);
    expect(onHold.useWhatIsThere.mock.calls.map((call) => call.slice(1))).toEqual([
      [ANN, 'f1'],
      [ANN, undefined],
    ]);
    expect(onHold.useWhatIsThere.mock.calls[0]?.[0]).toMatchObject(admin);
  });

  it.each([{}, { fromNothing: false }, { fingerprint: 'f1', fromNothing: true }])(
    'do nothing when it is not clear what was on the page: %j',
    async (body) => {
      const { onHold, use } = world();
      expect((await use(body)).statusCode).toBe(400);
      expect(onHold.useWhatIsThere).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['changed-since', 409, { reason: 'changed-since' }],
    ['not-stopped', 409, { reason: 'changed-since' }],
    ['jobs-left', 409, { reason: 'work-not-over' }],
    ['cannot-read', 409, { reason: 'folder-unreadable', problemCode: 'RECORD-02' }],
    ['no_such_person', 404, {}],
    ['only-admins', 403, {}],
  ] as const)('say why nothing was done: %s', async (reason, statusCode, more) => {
    const { use } = world({ ok: false, reason });
    const response = await use({ fingerprint: 'f1' });
    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toMatchObject({ statusCode, ...more });
  });
});
