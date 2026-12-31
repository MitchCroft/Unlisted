import { useEffect, useState, type ReactElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  CONSENT_WORDINGS,
  ROUTES,
  type AnswerOf,
  type Route,
  type RouteName,
} from '@unlisted/core';
import { Problem } from '../../ui/index.js';
import { Server, type Sent } from '../send.js';
import { PretendPage } from './page.js';
import { PretendServer } from './pretend-server.js';
import { BEN, ZOE } from './world.js';

function setup() {
  const onWhoChanged = vi.fn();
  const pretend = new PretendServer();
  return { pretend, onWhoChanged, server: new Server({ fetch: pretend.fetch, onWhoChanged }) };
}

async function signedIn() {
  const all = setup();
  await all.server.send(ROUTES.whoIsSignedIn, {});
  return all;
}

const params = { personId: ZOE };

/** Smallest use of a route by a screen: it loads, shows a failure, and tries again. */
function Names({ server }: { readonly server: Server }): ReactElement {
  const [sent, setSent] = useState<Sent<AnswerOf<typeof ROUTES.people>>>();
  const load = (): void => void server.send(ROUTES.people, {}).then(setSent);
  useEffect(load, [server]);
  if (sent === undefined) return <p>Loading</p>;
  if (!sent.ok) {
    return <Problem failure={sent.failure} actions={<button onClick={load}>Again</button>} />;
  }
  return <p>{sent.answer.people.map(({ displayName }) => displayName).join(', ')}</p>;
}

describe('[pretend-server] a screen against it', () => {
  it('shows made-up people', async () => {
    const { server } = setup();
    render(<Names server={server} />);
    expect(screen.getByText('Loading')).toBeInTheDocument();
    expect(await screen.findByText(/^Zoe Example, /)).toBeInTheDocument();
  });

  it('shows the code of a failure, and goes on once it is over', async () => {
    const { server, pretend } = setup();
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' });
    render(<Names server={server} />);
    expect(await screen.findByText('DATABASE-02')).toBeInTheDocument();
    pretend.behave({ kind: 'works' });
    fireEvent.click(screen.getByRole('button', { name: 'Again' }));
    expect(await screen.findByText(/^Zoe Example/)).toBeInTheDocument();
  });
});

const answered = async <T,>(sent: Promise<Sent<T>>): Promise<T> => {
  const result = await sent;
  if (!result.ok) throw new Error(`Refused: ${JSON.stringify(result.failure)}`);
  return result.answer;
};

describe('[pretend-server] what it can do', () => {
  it('is slow for as long as it is told', async () => {
    const waited: number[] = [];
    const pretend = new PretendServer((ms) => {
      waited.push(ms);
      return Promise.resolve();
    });
    pretend.behave({ kind: 'slow', ms: 3000 });
    const server = new Server({ fetch: pretend.fetch, onWhoChanged: vi.fn() });
    expect(await server.send(ROUTES.people, {})).toMatchObject({ ok: true });
    expect(waited).toEqual([3000]);
  });

  it('refuses for a reason, on one route only if that is wanted', async () => {
    const { server, pretend } = await signedIn();
    const refusal = { reason: 'already-added', details: { id: ZOE } } as const;
    pretend.behave({ kind: 'refuses', refusal }, 'saveChoices');
    const sent = await server.send(ROUTES.saveChoices, { params, body: { displayName: 'Z' } });
    expect(sent).toMatchObject({ ok: false, error: { statusCode: 409, ...refusal } });
    expect(await server.send(ROUTES.people, {})).toMatchObject({ ok: true });
  });

  it('gives no answer, and signs out', async () => {
    const { server, pretend, onWhoChanged } = await signedIn();
    pretend.behave({ kind: 'no-connection' });
    expect(await server.send(ROUTES.people, {})).toMatchObject({ failure: { kind: 'no-answer' } });
    pretend.behave({ kind: 'works' });
    pretend.world.signedIn = false;
    expect(await server.send(ROUTES.people, {})).toMatchObject({ failure: { status: 401 } });
    expect(onWhoChanged).toHaveBeenCalledOnce();
  });

  it('does what was asked although its answer gets lost', async () => {
    const { server, pretend } = await signedIn();
    pretend.behave({ kind: 'loses-answer' }, 'saveChoices');
    const sent = await server.send(ROUTES.saveChoices, { params, body: { displayName: 'Z' } });
    expect(sent).toMatchObject({ failure: { kind: 'no-answer' } });
    expect(pretend.world.of(ZOE).person.displayName).toBe('Z');
  });

  it('checks what comes in as the server does', async () => {
    const { server, pretend } = setup();
    const body = { givenFor: 'self', basedOn: 1, wordingId: 'x'.repeat(200) } as const;
    // Without having asked who is signed in, the page has nothing to show that it is the app.
    expect(await server.send(ROUTES.agree, { params, body })).toMatchObject({
      failure: { status: 403 },
    });
    await server.send(ROUTES.whoIsSignedIn, {});
    expect(await server.send(ROUTES.agree, { params, body })).toMatchObject({
      error: { statusCode: 400, problems: [{ field: 'wordingId' }] },
    });
    expect((await pretend.fetch('/api/nothing', {})).status).toBe(404);
    const stranger = { params: { personId: 'nobody' } };
    expect(await server.send(ROUTES.overview, stranger)).toMatchObject({
      failure: { status: 404 },
    });
  });
});

describe('[pretend-server] what it answers', () => {
  it('[isolation-rule-6] has something for every question, and never a password, token or key', async () => {
    const { server, pretend } = await signedIn();
    const { requests, replies } = pretend.world.of(ZOE);
    const values: Readonly<Record<string, string>> = {
      personId: ZOE,
      ref: requests[0]?.ref ?? '',
      replyId: replies[0]?.id ?? '',
    };
    const names = new Set<string>();
    const collect = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      for (const [name, inner] of Object.entries(value)) {
        names.add(name);
        collect(inner);
      }
    };
    const questions = Object.entries(ROUTES).filter(([, { method }]) => method === 'GET');
    for (const [name, route] of questions as [RouteName, Route][]) {
      const asks = {
        params: values,
        ...(name === 'consentWording' ? { query: { givenFor: 'self' } } : {}),
      };
      collect(await answered(server.send(route, asks)));
    }
    expect(names.size).toBeGreaterThan(80);
    expect(
      [...names].filter(
        (name) => /password|token|secret|key$/i.test(name) && name !== 'takesPasswords',
      ),
    ).toEqual([]);
  });

  it('has a request for each list, and one for each thing that somebody can be asked', () => {
    const { requests } = new PretendServer().world.of(ZOE);
    const buckets = new Set(
      requests.map(({ status }) => status.kind === 'mapped' && status.bucket),
    );
    expect(buckets.size).toBe(6);
    expect(new Set(requests.map(({ toDo }) => toDo)).size).toBe(9);
  });

  it('asks before more companies get the details, and takes only its own number', async () => {
    const { server } = await signedIn();
    const save = (moreCompanies?: {
      settings: 'startingSet'[];
      companies: number;
      basedOn: number;
    }) =>
      server.send(ROUTES.saveChoices, {
        params,
        body: { startingSet: 'all', ...(moreCompanies === undefined ? {} : { moreCompanies }) },
      });
    const asked = await save();
    if (asked.ok || asked.error?.reason !== 'confirm-more-companies')
      throw new Error('No question');
    const { companies, basedOn } = asked.error.details;
    const yes = { settings: ['startingSet' as const], companies, basedOn };
    expect(await save({ ...yes, companies: companies + 1 })).toMatchObject({
      error: { reason: 'confirm-more-companies' },
    });
    // As the real one: the yes was for details that are other ones by now.
    expect(await save({ ...yes, basedOn: basedOn - 1 })).toMatchObject({
      error: { reason: 'changed-since' },
    });
    expect(await save(yes)).toMatchObject({ ok: true, answer: { person: { startingSet: 'all' } } });
  });

  it('needs another consent after a change of the details', async () => {
    const { server, pretend } = await signedIn();
    const { details, detailsVersion } = pretend.world.of(ZOE).person;
    if (details === undefined) throw new Error('No details');
    const save = (basedOn: number) =>
      server.send(ROUTES.saveDetails, {
        params,
        body: { basedOn, details: { ...details, city: 'Leeds' } },
      });
    expect(await save(detailsVersion + 1)).toMatchObject({ error: { reason: 'changed-since' } });
    expect(await save(detailsVersion)).toMatchObject({
      ok: true,
      answer: { mustAgreeAgain: true },
    });
    expect(pretend.world.of(ZOE).person.wordingId).toBeUndefined();
    expect(await answered(server.send(ROUTES.letters, { params }))).toMatchObject({
      whyNotSend: 'no-consent',
    });
    const { id: wordingId } = await answered(
      server.send(ROUTES.consentWording, { query: { givenFor: 'self' } }),
    );
    const body = { wordingId, givenFor: 'self', basedOn: detailsVersion + 1 } as const;
    expect(await server.send(ROUTES.agree, { params, body })).toMatchObject({
      ok: true,
      answer: { hasConsent: true, wordingId },
    });
  });

  it('answers like `People` when the same details are sent again with an old version', async () => {
    const { server, pretend } = await signedIn();
    const { person } = pretend.world.of(ZOE);
    const { details } = person;
    if (details === undefined) throw new Error('No details');
    const save = (more: Partial<typeof details>) =>
      server.send(ROUTES.saveDetails, {
        params,
        body: { basedOn: 1, details: { ...details, ...more } },
      });
    expect(await save({ otherEmails: [], city: ' York ' })).toMatchObject({
      ok: true,
      answer: { person: { detailsVersion: 3, hasConsent: true }, mustAgreeAgain: false },
    });
    // Whether the place is right is asked before the version is looked at.
    expect(
      await save({ place: 'us_other', country: 'United States', region: 'Somewhere' }),
    ).toMatchObject({
      error: { reason: 'confirm-place' },
    });
    expect(await save({ city: 'Leeds' })).toMatchObject({ error: { reason: 'changed-since' } });
    expect(person).toMatchObject({ details, detailsVersion: 3, hasConsent: true });
  });

  it('sends exactly the letters that were on the screen, once', async () => {
    const { server } = await signedIn();
    const shown = await answered(server.send(ROUTES.letters, { params }));
    const names = shown.letters
      .filter(({ byHandOnly }) => !byHandOnly)
      .map(({ ref, followUp, fingerprint }) => ({
        ref,
        ...(followUp === undefined ? {} : { followUp }),
        fingerprint,
      }));
    const send = (letters: typeof names, basedOn = shown.detailsVersion) =>
      server.send(ROUTES.sendLetters, {
        params,
        body: {
          listVersion: shown.listVersion,
          basedOn,
          letters,
          setAside: names.slice(0, 1),
        },
      });
    const other = names.slice(1).map((name) => ({ ...name, fingerprint: 'another' }));
    expect(await send(other)).toMatchObject({ error: { reason: 'letters-changed' } });
    expect(await send(names.slice(1), shown.detailsVersion + 1)).toMatchObject({
      error: { reason: 'letters-changed' },
    });
    expect(await send(names.slice(2))).toMatchObject({ error: { reason: 'letters-changed' } });
    expect(await send(names.slice(1))).toMatchObject({ ok: true, answer: { state: 'running' } });
    expect(await send(names.slice(1))).toMatchObject({ ok: true, answer: { state: 'running' } });
    const ended = await answered(server.send(ROUTES.sending, { params }));
    expect(ended).toMatchObject({ state: 'ended', setAside: [{ ref: names[0]?.ref }] });
    expect(ended.state === 'ended' && ended.went).toHaveLength(names.length - 1);
  });

  it('takes a decision only about what is there now, and some only from the owner', async () => {
    const { server, pretend } = await signedIn();
    const [letter] = pretend.world.of(ZOE).letters;
    const old = { letters: [{ ref: letter?.ref ?? '', fingerprint: 'old' }] };
    expect(await server.send(ROUTES.setAsideLetters, { params, body: old })).toMatchObject({
      error: { reason: 'letters-changed' },
    });
    const form = { params: { ...params, ref: pretend.world.of(ZOE).requests[2]?.ref ?? '' } };
    const report = (fingerprint: string) =>
      server.send(ROUTES.sayFormSubmitted, { ...form, body: { fingerprint } });
    expect(await report('old')).toMatchObject({ error: { reason: 'letters-changed' } });
    expect(await report('form-1')).toMatchObject({ ok: true });
    const helped = { params: { personId: BEN }, body: { replyTexts: 'pasted' } } as const;
    expect(await server.send(ROUTES.chooseReplyTexts, helped)).toMatchObject({
      error: { statusCode: 403, reason: 'only-the-owner' },
    });
    const { person } = pretend.world.of(BEN);
    const moreCompanies = {
      settings: ['startingSet'],
      companies: 78,
      basedOn: person.detailsVersion,
    } as const;
    for (const body of [{ startingSet: 'all' }, { startingSet: 'all', moreCompanies }] as const) {
      const sent = await server.send(ROUTES.saveChoices, { params: { personId: BEN }, body });
      expect(sent).toMatchObject({ error: { statusCode: 403, reason: 'only-the-owner' } });
    }
    expect(person.startingSet).toBe('people-search');
  });

  it('makes the first admin, who then signs in', async () => {
    const { server, pretend } = setup();
    Object.assign(pretend.world, { signedIn: false, needsFirstAdmin: true });
    const login = { email: 'zoe@example.org', password: 'made up' };
    const body = { ...login, code: 'made up', displayName: 'Zoe' };
    const make = () => server.send(ROUTES.makeFirstAdmin, { body });
    expect(await make()).toEqual({ ok: true, answer: undefined });
    expect(await make()).toMatchObject({ error: { reason: 'nothing-to-set-up' } });
    expect(await server.send(ROUTES.whoIsSignedIn, {})).toMatchObject({ failure: { status: 401 } });
    expect(await server.send(ROUTES.signIn, { body: login })).toMatchObject({ ok: true });
    expect(await server.send(ROUTES.signOut, {})).toMatchObject({ ok: true });
  });

  it('never shows the password of a mailbox again', async () => {
    const { server } = await signedIn();
    const { settings } = await answered(server.send(ROUTES.mailbox, { params }));
    if (settings === undefined) throw new Error('No mailbox');
    const password = 'made-up-for-this-test';
    const saved = await answered(
      server.send(ROUTES.saveMailbox, { params, body: { settings, password } }),
    );
    expect(saved.test).toEqual({ state: 'running' });
    const tested = await answered(server.send(ROUTES.mailbox, { params }));
    expect(tested.test).toMatchObject({ state: 'passed' });
    expect(JSON.stringify([saved, tested])).not.toContain(password);
  });
});

describe('[pretend-server] [onboarding] the set-up from the mailbox on', () => {
  const settings = {
    username: 'lin@example.org',
    sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
    reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
  } as const;

  it('goes on once a test has passed, and is finished once', async () => {
    const { server } = await signedIn();
    const from = { city: 'Leeds', country: 'United Kingdom', place: 'uk' };
    const details = { name: 'Lin Example', email: 'lin@example.org', ...from };
    const body = { displayName: 'Lin', details };
    const { person } = await answered(server.send(ROUTES.addPerson, { body }));
    const its = { params: { personId: person.id } };
    const { id: wordingId } = CONSENT_WORDINGS.self;
    const yes = { wordingId, givenFor: 'self', basedOn: person.detailsVersion } as const;
    await answered(server.send(ROUTES.agree, { ...its, body: yes }));
    const setUp = async () => (await answered(server.send(ROUTES.person, its))).setUp;

    const wrong = { settings: { ...settings, username: '' }, password: '' };
    expect(await server.send(ROUTES.saveMailbox, { ...its, body: wrong })).toMatchObject({
      error: { problems: [{ field: 'settings.username' }, { field: 'password' }] },
    });
    const typed = { ...its, body: { settings, password: 'made-up' } };
    await answered(server.send(ROUTES.saveMailbox, typed));
    expect(await setUp()).toBe('mailbox');
    await answered(server.send(ROUTES.mailbox, its));
    expect(await setUp()).toBe('reply-texts');
    await answered(server.send(ROUTES.saveMailbox, typed));
    expect(await setUp()).toBe('mailbox');
    const finish = () => server.send(ROUTES.finishSetUp, { ...its, body: { byHand: false } });
    expect(await finish()).toMatchObject({ error: { reason: 'set-up-not-finished' } });

    await answered(server.send(ROUTES.mailbox, its));
    expect(await answered(finish())).toMatchObject({ setUp: 'none' });
    await answered(finish());
    expect((await answered(server.send(ROUTES.runs, its))).runs).toHaveLength(1);
  });
});

describe('[pretend-server] its page for developers', () => {
  it.each([
    ['works', /Zoe Example/],
    ['fails', /DATABASE-02/],
    ['no-connection', /connection|answer/i],
  ])('shows what a screen gets when it %s', async (way, shown) => {
    render(<PretendPage />);
    fireEvent.change(screen.getByLabelText('How it answers'), { target: { value: way } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect((await screen.findAllByText(shown)).length).toBeGreaterThan(0);
  });
});
