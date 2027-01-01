import {
  CONSENT_WORDINGS,
  PAGE_HEADER,
  ROUTES,
  SERVICE_LOGIN_ADDRESS,
  type AnswerOf,
  type Asks,
  type ErrorAnswer,
  type GoToService,
  type LettersToCheck,
  type RepliesAnswer,
  type RequestsAnswer,
  type Route,
  type RunAnswer,
  type SendingEnded,
  type SentLetters,
  type WaitingLetterAnswer,
} from '@unlisted/core';
import { expect, vi } from 'vitest';
import { browser } from '../server-for-pages.test-helper.js';
import type { Mailbox } from './mailbox.test-helper.js';

/** What the server said. `answer` is only what the route promises when `status` is 2xx. */
export interface Said<Answer> {
  readonly status: number;
  readonly answer: Answer;
  readonly error: ErrorAnswer;
}

/** As long as a slow machine needs. Nothing here waits for that long when all is well. */
const PATIENCE = { timeout: 90_000, interval: 50 };

/** Somebody with a browser of their own, who does over HTTP what the pages do. All data is synthetic. */
export class Visitor {
  private readonly fetch: ReturnType<typeof browser>;
  private fromThisPage: string | undefined;

  /** `server` is where it answers, and `baseUrl` what stands in the address bar. */
  constructor(
    server: string,
    private readonly baseUrl: string,
  ) {
    this.fetch = browser(server, baseUrl);
  }

  async send<R extends Route>(route: R, asks: Asks<R>): Promise<Said<AnswerOf<R>>> {
    const { params = {}, body } = asks as {
      readonly params?: Readonly<Record<string, string>>;
      readonly body?: unknown;
    };
    const url = route.url.replace(/:(\w+)/g, (_, name: string) =>
      encodeURIComponent(params[name] ?? ''),
    );
    const response = await this.fetch(url, {
      method: route.method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.fromThisPage === undefined ? {} : { [PAGE_HEADER]: this.fromThisPage }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    this.fromThisPage = response.headers.get(PAGE_HEADER) ?? this.fromThisPage;
    const text = await response.text();
    const read: unknown = text === '' ? undefined : JSON.parse(text);
    return {
      status: response.status,
      answer: read as AnswerOf<R>,
      error: read as ErrorAnswer,
    };
  }

  /** For what has to work. */
  async ask<R extends Route>(route: R, asks: Asks<R>): Promise<AnswerOf<R>> {
    const { answer, error, status } = await this.send(route, asks);
    expect([200, 202, 204], `${route.url}: ${JSON.stringify(error)}`).toContain(status);
    return answer;
  }

  /** Presses the button, goes to the service and comes back. Gives the page on which that ends. */
  async signInWithService(): Promise<string> {
    const pressed = await this.fetch(SERVICE_LOGIN_ADDRESS, { method: 'POST' });
    expect(pressed.status).toBe(200);
    const { goTo } = (await pressed.json()) as GoToService;
    const atService = await fetch(goTo, { redirect: 'manual' });
    const back = atService.headers.get('location') ?? '';
    expect(back.startsWith(`${this.baseUrl}/`), back).toBe(true);
    const returned = await this.fetch(back.slice(this.baseUrl.length), { redirect: 'manual' });
    await this.send(ROUTES.whoIsSignedIn, {});
    return returned.headers.get('location') ?? '';
  }

  /** Goes through the whole set-up, for themselves, in the order of the page. */
  async setUp(name: string, mailbox: Mailbox): Promise<Requests> {
    const details = { name, email: mailbox.username, city: 'Leeds', country: 'United Kingdom' };
    const { person } = await this.ask(ROUTES.addPerson, {
      body: { displayName: name, details: { ...details, place: 'uk' } },
    });
    const params = { personId: person.id };
    // Nobody can skip a part.
    const early = await this.send(ROUTES.finishSetUp, { params, body: { byHand: false } });
    expect([early.status, early.error.reason]).toEqual([409, 'no-consent']);
    await this.ask(ROUTES.agree, {
      params,
      body: {
        wordingId: CONSENT_WORDINGS.self.id,
        givenFor: 'self',
        basedOn: person.detailsVersion,
      },
    });
    const body = { settings: mailbox.settings, password: mailbox.password };
    await this.ask(ROUTES.saveMailbox, { params, body });
    await vi.waitFor(async () => {
      const { test } = await this.ask(ROUTES.mailbox, { params });
      expect(test).toMatchObject({ state: 'passed' });
    }, PATIENCE);
    await this.ask(ROUTES.saveChoices, {
      params,
      body: { startingSet: 'people-search', workContacts: false },
    });
    await this.ask(ROUTES.finishSetUp, { params, body: { byHand: false } });
    const requests = this.requestsOf(person.id);
    expect((await requests.untilIdle())[0]).toMatchObject({ kind: 'prepare', state: 'done' });
    return requests;
  }

  requestsOf(personId: string): Requests {
    return new Requests(this, personId);
  }
}

/** What the pages say of one person, without the times at which the app looked. */
export interface Pages {
  readonly requests: RequestsAnswer['requests'];
  readonly sent: SentLetters;
  readonly replies: RepliesAnswer['replies'];
  readonly letters: LettersToCheck['letters'];
}

/** The requests of one person, as the visitor sees them. */
export class Requests {
  readonly params: { readonly personId: string };

  constructor(
    private readonly visitor: Visitor,
    readonly personId: string,
  ) {
    this.params = { personId };
  }

  /** Until no work waits or runs. Gives all of it, the newest first. */
  untilIdle(): Promise<readonly RunAnswer[]> {
    return vi.waitFor(async () => {
      const { runs } = await this.visitor.ask(ROUTES.runs, this);
      expect(runs.filter(({ state }) => state === 'queued' || state === 'running')).toEqual([]);
      return runs;
    }, PATIENCE);
  }

  letters(): Promise<LettersToCheck> {
    return this.visitor.ask(ROUTES.letters, this);
  }

  /** Presses "Send" for exactly what was shown. */
  approve(shown: LettersToCheck): Promise<Said<AnswerOf<typeof ROUTES.sendLetters>>> {
    const { consent = '', detailsVersion: basedOn, letters, listVersion, mailbox = '' } = shown;
    const body = {
      ...{ basedOn, consent, listVersion, mailbox, setAside: [] },
      letters: letters.map(nameOf),
    };
    return this.visitor.send(ROUTES.sendLetters, { params: this.params, body });
  }

  /** Presses it, and waits until nothing goes any more. */
  async sendAll(shown: LettersToCheck): Promise<SendingEnded> {
    const { error, status } = await this.approve(shown);
    expect(status, JSON.stringify(error)).toBe(200);
    await this.untilIdle();
    const sending = await this.visitor.ask(ROUTES.sending, this);
    if (sending.state !== 'ended') throw new Error(`It has not ended, but is ${sending.state}`);
    return sending;
  }

  /** "Check now". */
  async look(): Promise<void> {
    await this.visitor.ask(ROUTES.lookForReplies, this);
    expect((await this.untilIdle())[0]).toMatchObject({ kind: 'read_replies', state: 'done' });
  }

  /** Everything on the pages that should be the same after a move to another computer. */
  async pages(): Promise<Pages> {
    const [requests, sent, { replies }, { letters }] = await Promise.all([
      this.visitor.ask(ROUTES.requests, this),
      this.visitor.ask(ROUTES.sentLetters, this),
      this.visitor.ask(ROUTES.replies, this),
      this.letters(),
    ]);
    return { requests: requests.requests, sent, replies, letters };
  }
}

const nameOf = ({
  fingerprint,
  followUp,
  ref,
}: WaitingLetterAnswer): Pick<WaitingLetterAnswer, 'fingerprint' | 'followUp' | 'ref'> => ({
  ...{ ref, fingerprint },
  ...(followUp === undefined ? {} : { followUp }),
});
