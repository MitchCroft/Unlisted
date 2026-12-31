import { describe, expect, it, vi } from 'vitest';
import { PAGE_HEADER, ROUTES } from '@unlisted/core';
import { Server } from './send.js';

const PERSON = '3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b';
const CODE = 'made-up-for-this-test';

function setup(...answers: (Response | Error)[]) {
  const asked: { url: string; init: RequestInit; headers: Headers }[] = [];
  const onWhoChanged = vi.fn();
  const server = new Server({
    fetch: (url, init) => {
      asked.push({ url, init, headers: new Headers(init.headers) });
      const answer = answers.shift() ?? new Error('Nothing more was expected');
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    onWhoChanged,
  });
  return { server, asked, onWhoChanged };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const refused = (statusCode: number, more: object = {}) =>
  json({ statusCode, error: 'Error', message: 'No', ...more }, statusCode);
const signedIn = () =>
  json({ id: 'a1', displayName: 'Zoe', email: 'zoe@example.org', role: 'user' }, 200, {
    [PAGE_HEADER]: CODE,
  });

describe('[http-messages] a request from the browser', () => {
  it('goes to the address of the route, and gives back the answer', async () => {
    const { server, asked } = setup(json({ requests: [], total: 0, damaged: 0 }));
    const result = await server.send(ROUTES.requests, {
      params: { personId: PERSON },
      query: { bucket: 'closed', search: 'a&b=c' },
    });
    expect(result).toEqual({ ok: true, answer: { requests: [], total: 0, damaged: 0 } });
    expect(asked[0]?.url).toBe(`/api/people/${PERSON}/requests?bucket=closed&search=a%26b%3Dc`);
    expect(asked[0]?.init).toMatchObject({ method: 'GET', credentials: 'same-origin' });
    expect(asked[0]?.init.body).toBeUndefined();
  });

  it("calls the browser's fetch as the browser wants it: on nothing", async () => {
    const calledOn: unknown[] = [];
    const server = new Server({
      fetch: function (this: unknown) {
        calledOn.push(this);
        return Promise.resolve(json({}));
      },
      onWhoChanged: vi.fn(),
    });
    expect(await server.send(ROUTES.people, {})).toMatchObject({ ok: true });
    expect(calledOn).toEqual([undefined]);
  });

  it('follows no proxy to another page, and keeps no answer', async () => {
    const { server, asked } = setup(json({}));
    await server.send(ROUTES.people, {});
    expect(asked[0]?.init).toMatchObject({ redirect: 'error', cache: 'no-store' });
  });

  it('gives nothing for an answer without a body', async () => {
    const { server } = setup(new Response(null, { status: 204 }));
    expect(await server.send(ROUTES.signOut, {})).toEqual({ ok: true, answer: undefined });
  });

  it('keeps an id inside its part of the address', async () => {
    const { server, asked } = setup(refused(404));
    await server.send(ROUTES.request, { params: { personId: PERSON, ref: 'a/../b?c#d' } });
    expect(asked[0]?.url).toBe(`/api/people/${PERSON}/requests/a%2F..%2Fb%3Fc%23d`);
  });

  it.each(['..', '.', '', '\ud800'])(
    'asks nothing for the id %j, which would lead elsewhere',
    async (ref) => {
      const { server, asked } = setup();
      const result = await server.send(ROUTES.request, { params: { personId: PERSON, ref } });
      expect(result).toMatchObject({ ok: false, failure: { kind: 'answer', status: 404 } });
      expect(asked).toEqual([]);
    },
  );

  it('[isolation-rule-6] shows that it comes from the app, only where it changes something', async () => {
    const { server, asked } = setup(signedIn(), json({}), json({}));
    const who = await server.send(ROUTES.whoIsSignedIn, {});
    expect(JSON.stringify(who)).not.toContain(CODE);
    await server.send(ROUTES.people, {});
    await server.send(ROUTES.markMessage, { params: { messageId: 'm1' }, body: { as: 'read' } });
    expect(asked.map(({ headers }) => headers.get(PAGE_HEADER))).toEqual([null, null, CODE]);
    expect(asked[2]?.init.body).toBe('{"as":"read"}');
    expect(asked[2]?.headers.get('content-type')).toBe('application/json');
    expect(asked.some(({ url }) => url.includes(CODE))).toBe(false);
  });

  it('tells the app once somebody is signed out, and forgets what it had', async () => {
    const { server, asked, onWhoChanged } = setup(signedIn(), refused(401), json({}));
    await server.send(ROUTES.whoIsSignedIn, {});
    const result = await server.send(ROUTES.people, {});
    expect(result).toMatchObject({ ok: false, failure: { kind: 'answer', status: 401 } });
    expect(onWhoChanged).toHaveBeenCalledOnce();
    await server.send(ROUTES.signOut, {});
    expect(asked[2]?.headers.get(PAGE_HEADER)).toBeNull();
  });

  it('finds out that somebody signed in again in another tab', async () => {
    const outOfDate = refused(403, { reason: 'page-out-of-date', details: {} });
    const { server, asked, onWhoChanged } = setup(signedIn(), outOfDate, json({}));
    await server.send(ROUTES.whoIsSignedIn, {});
    await server.send(ROUTES.signOut, {});
    expect(onWhoChanged).toHaveBeenCalledOnce();
    await server.send(ROUTES.signOut, {});
    expect(asked[2]?.headers.get(PAGE_HEADER)).toBeNull();
  });

  it('has nothing to tell when nobody was signed in to begin with', async () => {
    const { server, onWhoChanged } = setup(refused(401));
    expect(await server.send(ROUTES.whoIsSignedIn, {})).toMatchObject({ failure: { status: 401 } });
    expect(onWhoChanged).not.toHaveBeenCalled();
  });

  it('does not take a wrong password, or a proxy that wants one, for being signed out', async () => {
    const { server, onWhoChanged } = setup(
      signedIn(),
      refused(401, { reason: 'wrong-login', details: {} }),
      new Response('<html>', { status: 401 }),
    );
    await server.send(ROUTES.whoIsSignedIn, {});
    await server.send(ROUTES.signIn, { body: { email: 'zoe@example.org', password: 'made up' } });
    await server.send(ROUTES.people, {});
    expect(onWhoChanged).not.toHaveBeenCalled();
  });

  it('says why something was refused, with the code to look up', async () => {
    const { server } = setup(
      refused(409, { reason: 'confirm-delete-replies', details: { texts: 4 } }),
      refused(500, { problemCode: 'DISK-01' }),
    );
    const ask = { params: { personId: PERSON }, body: { replyTexts: 'nothing' } } as const;
    expect(await server.send(ROUTES.chooseReplyTexts, ask)).toMatchObject({
      ok: false,
      error: { reason: 'confirm-delete-replies', details: { texts: 4 } },
    });
    expect(await server.send(ROUTES.chooseReplyTexts, ask)).toMatchObject({
      failure: { kind: 'answer', status: 500, body: { problemCode: 'DISK-01' } },
      error: { problemCode: 'DISK-01' },
    });
  });

  it('says that there was no answer, without a connection and when it breaks in the middle', async () => {
    const broken = new ReadableStream({
      start: (controller) => {
        controller.error(new Error('gone'));
      },
    });
    const { server } = setup(new TypeError('Failed to fetch'), new Response(broken));
    for (let time = 0; time < 2; time += 1) {
      expect(await server.send(ROUTES.people, {})).toEqual({
        ok: false,
        failure: { kind: 'no-answer' },
        error: undefined,
      });
    }
  });

  it('takes no page of a proxy for an answer', async () => {
    const { server } = setup(new Response('<html>Sign in to the network</html>'));
    expect(await server.send(ROUTES.people, {})).toMatchObject({
      ok: false,
      failure: { kind: 'answer', status: 200, body: undefined },
    });
  });
});
