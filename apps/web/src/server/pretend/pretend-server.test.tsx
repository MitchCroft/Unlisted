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
import { nameOnly } from '../../letters/letters.js';
import { Problem } from '../../ui/index.js';
import { Server, type Sent } from '../send.js';
import { ENDS } from './made-up-sends.js';
import { giveLetters } from './many-requests.js';
import { PretendPage } from './page.js';
import { PretendServer } from './pretend-server.js';
import { BEN, NOW, ZOE, nameOf } from './world.js';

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
    Object.assign(pretend.world, {
      service: { name: 'Our home' },
      waits: { email: 'zoe@example.org', isVerified: true, displayName: 'Zoe Example' },
      ...{ connectedWith: { email: 'zoe@example.org' }, canDisconnect: false },
    });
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
        ...(name === 'startCheck' ? { query: { openedAt: 'https://unlisted.example.org' } } : {}),
      };
      collect(await answered(server.send(route, asks)));
    }
    expect(names.size).toBeGreaterThan(80);
    // Those say whether there is one, or can be one, as the type check of the routes makes sure.
    expect([...names].filter((name) => /password|token|secret|key$/i.test(name)).sort()).toEqual([
      'canChangePassword',
      'firstPassword',
      'takesPasswords',
    ]);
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
    const { consent, mailbox } = shown;
    const send = (letters: typeof names, basedOn = shown.detailsVersion, more = {}) =>
      server.send(ROUTES.sendLetters, {
        params,
        body: {
          listVersion: shown.listVersion,
          basedOn,
          ...(consent === undefined || mailbox === undefined
            ? { consent: 'none', mailbox: 'none' }
            : { consent, mailbox }),
          ...more,
          letters,
          setAside: names.slice(0, 1),
        },
      });
    const other = names.slice(1).map((name) => ({ ...name, fingerprint: 'another' }));
    expect(await send(other)).toMatchObject({ error: { reason: 'letters-changed' } });
    expect(await send(names.slice(1), shown.detailsVersion + 1)).toMatchObject({
      error: { reason: 'letters-changed' },
    });
    for (const more of [{ consent: 'another' }, { mailbox: 'another' }]) {
      expect(await send(names.slice(1), undefined, more)).toMatchObject({
        error: { reason: 'letters-changed' },
      });
    }
    expect(await send(names.slice(2))).toMatchObject({ error: { reason: 'letters-changed' } });
    expect(await send(names.slice(1))).toMatchObject({ ok: true, answer: { state: 'running' } });
    expect(await send(names.slice(1))).toMatchObject({ ok: true, answer: { state: 'running' } });
    const ended = await answered(server.send(ROUTES.sending, { params }));
    expect(ended).toMatchObject({ state: 'ended', setAside: [{ ref: names[0]?.ref }] });
    expect(ended.state === 'ended' && ended.went).toHaveLength(names.length - 1);
  });

  describe('[review-approve] what the pages with letters go through', () => {
    /** What the page sends for all letters that it shows. */
    async function pressSend(server: Server, yes: readonly string[] = []) {
      const shown = await answered(server.send(ROUTES.letters, { params }));
      const letters = shown.letters
        .filter(({ byHandOnly }) => !byHandOnly)
        .map(({ ref, followUp, fingerprint }) => ({
          ...{ ref, fingerprint, mayArriveTwice: yes.includes(ref) },
          ...(followUp === undefined ? {} : { followUp }),
        }));
      const { consent = 'none', detailsVersion: basedOn, listVersion, mailbox = 'none' } = shown;
      const body = { listVersion, basedOn, consent, mailbox, letters, setAside: [] };
      return server.send(ROUTES.sendLetters, { params, body });
    }
    const whyNot = async (server: Server) =>
      (await answered(server.send(ROUTES.letters, { params }))).whyNotSend;

    it('lets no reminder go after a look that failed, until the owner has looked', async () => {
      const { server, pretend } = await signedIn();
      const of = pretend.world.of(ZOE);
      of.remindersWait = true;
      of.letters = of.letters.map((each) => ({ ...each, kind: 'reminder' }));
      const shown = await answered(server.send(ROUTES.letters, { params }));
      expect([shown.remindersWait, shown.whyNotSend]).toEqual([true, undefined]);
      expect(await pressSend(server)).toMatchObject({
        ok: false,
        error: { reason: 'look-failed' },
      });
      const looked = (look: string) => server.send(ROUTES.lookedMyself, { params, body: { look } });
      expect(await looked('another')).toMatchObject({ error: { reason: 'another-look' } });
      expect(await looked(shown.failedLook ?? 'none')).toMatchObject({ ok: true });
      expect(await pressSend(server)).toMatchObject({ ok: true });
    });

    it('asks about a letter that somebody closed, by its name', async () => {
      const { server, pretend } = await signedIn();
      const of = pretend.world.of(ZOE);
      const [first] = of.letters;
      if (first === undefined) throw new Error('No letter');
      of.cannotBeTold = true;
      of.sending = {
        ...{ state: 'ended', id: 'send-1', at: NOW, mayHaveGone: 'one', canCloseAnyway: false },
        ...{ went: [], notDelivered: [], doubtful: [], refused: [], refusedWhenAsked: [] },
        ...{ setAside: [], stillWait: [], toTell: [] },
        stopped: { why: 'interrupted', problemCode: 'MAILBOX-03', letter: undefined },
        open: [{ ref: first.ref, company: first.company, kind: first.kind, said: 'nothing' }],
      };
      const say = (said: 'went' | 'close-anyway' | 'count-as-sent') =>
        server.send(ROUTES.sayWhatWent, {
          params,
          body: { sendId: 'send-1', letters: [{ ref: first.ref }], said },
        });
      expect(await pressSend(server)).toMatchObject({ error: { reason: 'open-question' } });
      expect(await say('count-as-sent')).toMatchObject({ error: { reason: 'letters-changed' } });
      expect(await say('went')).toMatchObject({
        answer: { open: [], toTell: [{ company: first.company }] },
      });
      expect(await say('close-anyway')).toMatchObject({ error: { reason: 'still-telling' } });
      expect(await whyNot(server)).toBe('still-telling');
      const now = await answered(server.send(ROUTES.sending, { params }));
      expect(now).toMatchObject({ canCloseAnyway: true });
      expect(await say('close-anyway')).toMatchObject({ answer: { toTell: [] } });
      expect(await pressSend(server)).toMatchObject({
        error: { reason: 'may-arrive-twice', details: { letters: [{ company: first.company }] } },
      });
      expect(await pressSend(server, [first.ref])).toMatchObject({ answer: { state: 'running' } });
    });

    it('notes what became of a whole list of letters at once, or of none', async () => {
      const { server, pretend } = await signedIn();
      const of = pretend.world.of(ZOE);
      giveLetters(of, 6);
      const letters = of.letters.map(nameOf);
      of.sendEnds = ENDS['cut-off-at-once'];
      expect(await pressSend(server)).toMatchObject({ ok: true });
      const shown = await answered(server.send(ROUTES.sending, { params }));
      if (shown.state !== 'ended') throw new Error('It has not ended');
      // What helps to find them, and how many of them can have gone.
      expect(shown.open.map(({ to, subject }) => ({ to, subject }))).toEqual(
        of.letters.map(({ to, subject }) => ({ to, subject })),
      );
      expect(shown).toMatchObject({ openAtMost: 6, beganAt: NOW });
      const say = (went: readonly number[], didNotGo: readonly number[], cannotTell = [5]) => {
        const named = (those: readonly number[]) =>
          letters.filter((_, at) => those.includes(at)).map(nameOnly);
        const about = { went: named(went), didNotGo: named(didNotGo) };
        return server.send(ROUTES.sayWhichWent, {
          params,
          body: { sendId: shown.id, ...about, cannotTell: named(cannotTell) },
        });
      };
      const changed = { error: { reason: 'letters-changed' } };
      expect(await say([0, 1], [1, 2])).toMatchObject(changed);
      expect(await say([], [], [])).toMatchObject(changed);
      const now = await answered(server.send(ROUTES.sending, { params }));
      expect(now).toMatchObject({ open: { length: 6 }, toTell: [] });
      // The fifth is not named, and stays as it is.
      expect(await say([0, 1], [2, 3])).toMatchObject({
        answer: {
          open: [
            { company: letters[4]?.company, said: 'nothing' },
            { company: letters[5]?.company, said: 'cannot-tell' },
          ],
          toTell: [{ said: 'went' }, { said: 'went' }],
          stillWait: [{ company: letters[2]?.company }, { company: letters[3]?.company }],
          openAtMost: 1,
        },
      });
      expect(await say([0, 1], [2, 3])).toMatchObject(changed);
      expect(await say([4], [2])).toMatchObject(changed);
    });

    it('notes what counts for a whole list of which somebody cannot tell, or nothing', async () => {
      const { server, pretend } = await signedIn();
      const of = pretend.world.of(ZOE);
      giveLetters(of, 6);
      of.today = { limit: 50, left: 1, isOneMoreUsed: false };
      const letters = of.letters.map(nameOf);
      const named = (...those: readonly number[]) =>
        letters.filter((_, at) => those.includes(at)).map(nameOnly);
      of.sendEnds = ENDS['cut-off-at-once'];
      expect(await pressSend(server)).toMatchObject({ ok: true });
      const shown = await answered(server.send(ROUTES.sending, { params }));
      if (shown.state !== 'ended') throw new Error('It has not ended');
      const sendId = shown.id;
      // Two answers and reminders of the six, and one first letter.
      const most = shown.openAtMost ?? 0;
      expect(most).toBeLessThan(5);
      const first = { sendId, went: [], didNotGo: [], cannotTell: named(0, 1, 2, 3, 4) };
      expect(await server.send(ROUTES.sayWhichWent, { params, body: first })).toMatchObject({
        answer: { openAtMost: 1, unsureAtMost: most },
      });
      const count = (sendAgain: readonly number[], countAsSent: readonly number[]) =>
        server.send(ROUTES.sayWhatCounts, {
          params,
          body: { sendId, sendAgain: named(...sendAgain), countAsSent: named(...countAsSent) },
        });
      const changed = { error: { reason: 'letters-changed' } };
      // One in both, none at all, and one of which nobody has said anything.
      expect(await count([0, 1], [1])).toMatchObject(changed);
      expect(await count([], [])).toMatchObject(changed);
      expect(await count([0], [5])).toMatchObject(changed);
      expect(await count([0], [1, 2])).toMatchObject({
        answer: {
          open: { length: 3 },
          stillWait: [{ company: letters[0]?.company }],
          toTell: [{ said: 'count-as-sent' }, { said: 'count-as-sent' }],
          unsureAtMost: 2,
        },
      });
      expect(await count([0], [1, 2])).toMatchObject(changed);
      expect(await whyNot(server)).toBe('open-question');
    });

    it('takes no answer about letters while the folder cannot be read', async () => {
      const { server, pretend } = await signedIn();
      const of = pretend.world.of(ZOE);
      of.sendEnds = ENDS['cut-off-at-once'];
      expect(await pressSend(server)).toMatchObject({ ok: true });
      of.folderUnreadable = true;
      const shown = await answered(server.send(ROUTES.sending, { params }));
      if (shown.state !== 'ended') throw new Error('It has not ended');
      expect(shown.folderUnreadable).toBe(true);
      expect(shown).not.toHaveProperty('openAtMost');
      const [name] = shown.open.map(nameOnly);
      if (name === undefined) throw new Error('No letter');
      const no = { error: { reason: 'folder-unreadable' } };
      const body = { sendId: shown.id, letters: [name], said: 'went' as const };
      expect(await server.send(ROUTES.sayWhatWent, { params, body })).toMatchObject(no);
      const list = { sendId: shown.id, went: [name], didNotGo: [], cannotTell: [] };
      expect(await server.send(ROUTES.sayWhichWent, { params, body: list })).toMatchObject(no);
      const counts = { sendId: shown.id, sendAgain: [name], countAsSent: [] };
      expect(await server.send(ROUTES.sayWhatCounts, { params, body: counts })).toMatchObject(no);
      of.folderUnreadable = false;
      expect(await server.send(ROUTES.sayWhichWent, { params, body: list })).toMatchObject({
        ok: true,
      });
    });

    it('says of letters that were cut off only as many as the day had room for', async () => {
      const { server, pretend } = await signedIn();
      const of = pretend.world.of(ZOE);
      giveLetters(of, 12);
      of.today = { limit: 50, left: 4, isOneMoreUsed: false };
      of.sendEnds = ENDS['cut-off'];
      expect(await pressSend(server)).toMatchObject({ ok: true });
      const shown = await answered(server.send(ROUTES.sending, { params }));
      // Two of the three answers and reminders went. Of the first letters, four could go.
      expect(shown).toMatchObject({ open: { length: 10 }, openAtMost: 5 });
    });

    it('keeps letters that could not be set aside or marked, and says so', async () => {
      const { server, pretend } = await signedIn();
      const of = pretend.world.of(ZOE);
      const [first, second] = of.letters.filter(({ byHandOnly }) => !byHandOnly);
      if (first === undefined || second === undefined) throw new Error('No letters');
      of.cannotAct = true;
      const old = await answered(server.send(ROUTES.letters, { params }));
      const shown = ({ ref, followUp, fingerprint }: typeof first) => ({
        ...{ ref, fingerprint },
        ...(followUp === undefined ? {} : { followUp }),
      });
      const body = { letters: [shown(first)] };
      await answered(server.send(ROUTES.setAsideLetters, { params, body }));
      await answered(server.send(ROUTES.markLetterSent, { params, body: shown(second) }));
      const now = await answered(server.send(ROUTES.letters, { params }));
      const problems = new Map(now.letters.map(({ didNotWork, ref }) => [ref, didNotWork]));
      expect([problems.get(first.ref), problems.get(second.ref)]).toEqual([
        'set-aside',
        'mark-sent',
      ]);
      expect(now.listVersion).not.toBe(old.listVersion);
      expect(await pressSend(server)).toMatchObject({
        error: { reason: 'may-arrive-twice', details: { letters: [{ company: second.company }] } },
      });
      expect(await pressSend(server, [second.ref])).toMatchObject({ answer: { state: 'running' } });
    });

    it('refuses to send while something is set aside or marked, and does it later', async () => {
      const { server, pretend } = await signedIn();
      const of = pretend.world.of(ZOE);
      const [first] = of.letters.filter(({ byHandOnly }) => !byHandOnly);
      if (first === undefined) throw new Error('No letters');
      of.takesLong = true;
      const body = { letters: [{ ref: first.ref, fingerprint: first.fingerprint }] };
      expect(await answered(server.send(ROUTES.setAsideLetters, { params, body }))).toMatchObject({
        kind: 'act',
        state: 'running',
      });
      expect(of.letters).toContain(first);
      expect(await whyNot(server)).toBe('still-telling');
      expect(await pressSend(server)).toMatchObject({ error: { reason: 'still-telling' } });
      of.finishWork?.();
      expect(of.letters).not.toContain(first);
      expect((await answered(server.send(ROUTES.runs, { params }))).runs[0]?.state).toBe('done');
      expect(await whyNot(server)).toBeUndefined();
    });

    it('says of the work that did not get done that it failed', async () => {
      const { server, pretend } = await signedIn();
      const of = pretend.world.of(ZOE);
      const [first] = of.letters;
      if (first === undefined) throw new Error('No letters');
      of.cannotAct = true;
      const { ref, fingerprint } = first;
      const mark = { params, body: { ref, fingerprint } };
      expect(await answered(server.send(ROUTES.markLetterSent, mark))).toMatchObject({
        state: 'failed',
      });
      const body = { letters: [{ ref, fingerprint }] };
      await answered(server.send(ROUTES.setAsideLetters, { params, body }));
      // That somebody sent it still needs an answer before it goes. The page of the request says it as well.
      expect(of.letters[0]?.didNotWork).toBe('mark-sent');
      const request = await answered(
        server.send(ROUTES.request, { params: { ...params, ref: first.ref } }),
      );
      expect(request.waiting[0]?.didNotWork).toBe('mark-sent');
      of.folderBehind = true;
      expect(await answered(server.send(ROUTES.takeOutNotChosen, { params }))).toMatchObject({
        state: 'failed',
      });
      expect(await whyNot(server)).toBe('folder-behind');
    });

    it('stops a send while the removal tool has other details', async () => {
      const { server, pretend } = await signedIn();
      pretend.world.of(ZOE).folderBehind = true;
      await answered(pressSend(server));
      expect(await answered(server.send(ROUTES.sending, { params }))).toMatchObject({
        went: [],
        stopped: { why: 'folder-behind' },
      });
    });

    it('says that the removal tool has other details, until one press hands them over', async () => {
      const { server, pretend } = await signedIn();
      pretend.world.of(ZOE).folderBehind = true;
      expect(await whyNot(server)).toBe('folder-behind');
      await answered(server.send(ROUTES.takeOutNotChosen, { params }));
      expect(await whyNot(server)).toBeUndefined();
    });

    it('stops for a company that is not chosen, until its letters are taken out', async () => {
      const { server, pretend } = await signedIn();
      const of = pretend.world.of(ZOE);
      const before = of.letters.length;
      of.notChosen = of.letters.slice(0, 1);
      expect(await whyNot(server)).toBeUndefined();
      await answered(pressSend(server));
      const ended = await answered(server.send(ROUTES.sending, { params }));
      expect(ended).toMatchObject({ went: [], stopped: { why: 'not-chosen' } });
      expect(await whyNot(server)).toBe('not-chosen');
      expect(await answered(server.send(ROUTES.takeOutNotChosen, { params }))).toMatchObject({
        kind: 'prepare',
      });
      expect(of.letters).toHaveLength(before - 1);
      expect(await whyNot(server)).toBeUndefined();
    });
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
