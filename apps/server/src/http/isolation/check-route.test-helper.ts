import { isDeepStrictEqual } from 'node:util';
import type { PersonAction } from '@unlisted/core';
import type { LightMyRequestResponse } from 'fastify';
import type { DeclaredRoute } from '../access/route-access.js';
import {
  ANN,
  BEN,
  CALLERS,
  CLEO,
  HOUSEHOLDS,
  NOTHING,
  accountMarks,
  type Caller,
  type Household,
  type Things,
} from './callers.test-helper.js';
import type { Before, World, Worlds } from './world.test-helper.js';

/**
 * Who may use a route, as whoever adds it means it. It does not come from the route itself: then a route that
 * lets the wrong people in would only be asked whether it does what it says.
 */
export type Who =
  /** Also without signing in. The answer is about nobody. */
  | 'anyone'
  /** Every account. The answer is about nobody. */
  | 'signed-in'
  /** Every account, and each gets only what is theirs, such as the list of people. */
  | 'each-their-own'
  /** The account that the thing in the address belongs to, such as a channel. */
  | 'whose-it-is'
  | 'admin'
  /** The owner of the person, and no helper, whatever they may do. */
  | 'owner'
  /** The owner of the person, and the helpers who may do that. */
  | PersonAction;

export interface Entry {
  readonly who: Who;
  /** Without anything about somebody, or made from what is hers when that is Ann. */
  readonly body?: object | ((its: Things) => object);
  readonly query?: Readonly<Record<string, string>> | ((its: Things) => Record<string, string>);
  /** What everybody gets who may use it, when this request is no success. */
  readonly answer?: { readonly statusCode: number; readonly reason: string };
  /** What has to be there besides, for a request that works only then. */
  readonly before?: Before;
  /** Why the answer to Ann has nothing in it that is hers, when that is right for a route about a person. */
  readonly showsNothing?: string;
  /** Why the request rightly changes nothing, when it is not one for reading. */
  readonly changesNothing?: string;
  /** Why an admin rightly gets the names and the ids of people whom they cannot see, and nothing else. */
  readonly adminSeesNames?: string;
  /**
   * Why an admin rightly ends the jobs that the account in the address asked for and that wait, without seeing
   * whom they are about. Only that change is left out of what is not theirs: a job of somebody else, one that
   * ends in another way, and every other row still count.
   */
  readonly endsWaitingJobs?: string;
  /**
   * Why whoever asks rightly sets a new password for Ann, with a link for that in the body. Only what belongs to
   * it is left out of what is not theirs: her password, the end of her sessions and of her links, and the line
   * in the audit trail. A session that is new, and every other row, still count.
   */
  readonly newPasswordOfAnn?: string;
}

type Method = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE';
/** By method and address, as the route has them. The one of `GET` stands for `HEAD` as well. */
export type Entries = Readonly<Record<`${Method} /${string}`, Entry>>;

const FOLDER = 'apps/server/src/http/isolation';
const LIST = `${FOLDER}/entries.test-helper.ts`;

/** What is wrong with the list of entries: routes that are missing, and entries without a route. */
export function gapsIn(entries: Entries, routes: readonly DeclaredRoute[]): readonly string[] {
  const all = new Set(routes.map(({ method, url }) => `${method} ${url}`));
  // One for reading stands for both.
  const names = [...all].filter(
    (name) => !name.startsWith('HEAD ') || !all.has(name.replace('HEAD', 'GET')),
  );
  const missing = names.filter((name) => !Object.hasOwn(entries, name));
  const left = Object.keys(entries).filter((name) => !names.includes(name));
  const twice = [...all].filter(
    (name) => routes.filter(({ method, url }) => `${method} ${url}` === name).length > 1,
  );
  return [
    ...missing.map(
      (name) =>
        `${name} is not in the access matrix. Add who may use it, and a request that works, to ${LIST}. ` +
        'How to do that is in docs/architecture/testing.md, "A new route"',
    ),
    ...left.map(
      (name) =>
        `${name} is in the access matrix, but the server has no such route. Take it out of ${LIST}`,
    ),
    ...twice.map(
      (name) => `${name} is there more than once, and the access matrix asks only one of them`,
    ),
  ];
}

/** Sends the request of one entry as everybody, and says what is not as it has to be. */
export async function problemsOf(
  name: string,
  entry: Entry,
  worlds: Pick<Worlds, 'open'>,
): Promise<readonly string[]> {
  const [method, url = ''] = name.split(' ') as [Method, string?];
  const inAddress = [...url.matchAll(/:(\w+)/g)].map((found) => found[1] ?? '');
  const unknown = inAddress.filter((each) => !Object.hasOwn(NOTHING, each));
  if (unknown.length > 0) {
    return unknown.map(
      (each) =>
        `${name}: the matrix does not know :${each}. Add ${each} to Things in ` +
        `${FOLDER}/callers.test-helper.ts, and the thing itself to ${FOLDER}/stored.test-helper.ts`,
    );
  }
  const stage = new Stage(worlds, entry.before);
  try {
    const { app } = await stage.world();
    const withHead = method === 'GET' && app.hasRoute({ method: 'HEAD', url });
    const problems: string[] = [];
    for (const each of withHead ? [method, 'HEAD' as const] : [method]) {
      problems.push(...(await askedByAll({ method: each, url, inAddress, entry, stage })));
    }
    return problems;
  } finally {
    await stage.leave();
  }
}

/** Gives out one server for as long as nothing on it has changed. */
class Stage {
  private current: World | undefined;

  constructor(
    private readonly worlds: Pick<Worlds, 'open'>,
    private readonly before: Before | undefined,
  ) {}

  async world(): Promise<World> {
    return (this.current ??= await this.worlds.open(this.before));
  }

  async leave(): Promise<void> {
    await this.current?.close();
    this.current = undefined;
  }
}

interface Asked {
  readonly method: Method;
  readonly url: string;
  /** The names of the things in the address. */
  readonly inAddress: readonly string[];
  readonly entry: Entry;
  readonly stage: Stage;
}

async function askedByAll(asked: Asked): Promise<readonly string[]> {
  const { method, url, entry } = asked;
  const problems: string[] = [];
  const say = (who: string, found: readonly string[]): void => {
    problems.push(...found.map((problem) => `${method} ${url}, asked by ${who}: ${problem}`));
  };
  for (const caller of CALLERS) say(caller.name, await problemsFor(caller, asked));

  // Whoever may do it for Ann tries it with what is not theirs. Everybody else gets a refusal anyway.
  const mayDoIt = CALLERS.filter((caller) => answerFor(caller, entry.who) === 'yes');
  const helper = mayDoIt.filter(({ kind }) => kind === 'helper').at(-1);
  for (const [caller, whose, name] of [
    [mayDoIt.find(({ kind }) => kind === 'owner'), BEN, 'Ben'],
    [helper, CLEO, 'Cleo'],
  ] as const) {
    if (caller === undefined) continue;
    for (const places of mixesOf(placesIn(asked))) {
      const what = places.map((place) => `${place.name} in the ${place.part}`).join(' and ');
      const found = await problemsWithTheirs(caller, whose.things, places, asked);
      say(`${caller.name}, with ${name}'s ${what}`, found);
    }
  }
  return problems;
}

/** Where a request names a thing. */
interface Place {
  readonly part: 'address' | 'query' | 'body';
  readonly name: keyof Things;
}

function placesIn({ inAddress, entry }: Asked): readonly Place[] {
  const usedBy = (part: Entry['body'] | Entry['query']): readonly string[] => {
    const used = new Set<string>();
    const watched = new Proxy(ANN.things, {
      get: (things, name: keyof Things) => {
        used.add(name);
        return things[name];
      },
    });
    if (typeof part === 'function') part(watched);
    return [...used];
  };
  const names = { address: inAddress, query: usedBy(entry.query), body: usedBy(entry.body) };
  return Object.entries(names).flatMap(([part, used]) =>
    used.map((name) => ({ part, name }) as Place),
  );
}

/**
 * Which of them to fill in with what is somebody else's. Each alone, so that one check cannot hide that another
 * is missing. And all below the person together, for a check that only compares them with each other.
 */
function mixesOf(places: readonly Place[]): readonly (readonly Place[])[] {
  const below = places.filter(({ name }) => name !== 'personId');
  return [...places.map((place) => [place]), ...(below.length > 1 ? [below] : [])];
}

/** The request about Ann, from this one. */
async function problemsFor(caller: Caller, asked: Asked): Promise<readonly string[]> {
  const { method, entry } = asked;
  const { who } = entry;
  const expected = answerFor(caller, who);
  const sent = await send(caller, withThese([], NOTHING), asked);
  const { response, changes } = sent;
  const endsJobs = expected === 'yes' && who === 'admin' && entry.endsWaitingJobs !== undefined;
  const setsPassword = expected === 'yes' && entry.newPasswordOfAnn !== undefined;
  const others = endsJobs
    ? withoutEndedJobs(changes, ANN.things.account)
    : setsPassword
      ? withoutNewPassword(sent, ANN.things.account)
      : changes;
  const problems = [
    ...wrongStatus(response, expected === 'yes' ? (entry.answer ?? 'yes') : expected),
    ...notForThem(response, others, mayHaveNames(notFor(caller, who), caller, entry)),
  ];
  if (endsJobs && others.length === changes.length) {
    problems.push('it has ended no job that waits, so endsWaitingJobs does not fit');
  }
  if (setsPassword && others.length === changes.length) {
    problems.push('it has set no new password of Ann, so newPasswordOfAnn does not fit');
  }
  if (expected !== 'yes') {
    if (changes.length > 0) {
      problems.push(`it was refused, and has changed something: ${placesOf(changes)}`);
    }
    // A helper who may not do this knows that Ann is there. What she has must not make a difference.
    const isKnown = caller.kind === 'helper' && expected === 403 && who !== 'admin';
    const places = placesIn(asked).filter(({ name }) => !isKnown || name !== 'personId');
    if (places.length > 0) problems.push(...(await tellsMore(caller, response, places, asked)));
    return problems;
  }
  const isForReading = method === 'GET' || method === 'HEAD';
  if (isForReading && changes.length > 0) {
    problems.push(`it is for reading, and has changed something: ${placesOf(changes)}`);
  }
  const mayStay = isForReading || entry.answer !== undefined || entry.changesNothing !== undefined;
  if (!mayStay && response.statusCode < 300 && changes.length === 0) {
    problems.push(
      'it has changed nothing, so the matrix cannot notice a change that is wrong. ' +
        'Give it a request that changes something, or say in changesNothing why that is right',
    );
  }
  if (who === 'anyone' || who === 'signed-in') {
    const about = firstIn(response, [
      ...HOUSEHOLDS.flatMap(everythingOf),
      ...accountMarks(CALLERS),
    ]);
    if (about !== undefined) {
      problems.push(`the answer is about somebody (${nameOf(about)}), so '${who}' does not fit`);
    }
  } else if (who !== 'admin' && caller.kind === 'owner' && method === 'GET') {
    const isBlind = firstIn(response, everythingOf(ANN)) === undefined;
    if (isBlind && entry.showsNothing === undefined) {
      problems.push(
        'the answer has nothing of hers in it, so the matrix cannot notice when somebody else gets it. ' +
          `Put it into ${FOLDER}/stored.test-helper.ts with her mark, or say in showsNothing why that is right`,
      );
    }
  }
  return problems;
}

/** A request about Ann with some things of somebody else. That has to be as if they did not exist. */
async function problemsWithTheirs(
  caller: Caller,
  theirs: Things,
  places: readonly Place[],
  asked: Asked,
): Promise<readonly string[]> {
  const { response, changes } = await send(caller, withThese(places, theirs), asked);
  const isInAddress = places.some(({ part }) => part === 'address');
  return [
    ...(isInAddress ? wrongStatus(response, 404) : []),
    ...notForThem(response, changes, notFor(caller, asked.entry.who)),
    ...(await tellsMore(caller, response, places, asked)),
  ];
}

/** What somebody has to get: a refusal with this status, or what the route is for. */
function answerFor(caller: Caller, who: Who): 'yes' | 401 | 403 | 404 {
  if (who === 'anyone') return 'yes';
  if (caller.kind === 'nobody') return 401;
  if (who === 'signed-in' || who === 'each-their-own') return 'yes';
  if (who === 'admin') return caller.kind === 'admin' ? 'yes' : 403;
  if (caller.kind === 'owner') return 'yes';
  // Whoever has nothing to do with Ann must not learn that she, or anything of hers, is there.
  if (caller.kind !== 'helper' || who === 'whose-it-is') return 404;
  if (who === 'owner') return 403;
  if (who === 'view') return 'yes';
  const may = who === 'manage' ? caller.right === 'manage' : caller.permissions.includes(who);
  return may ? 'yes' : 403;
}

const everythingOf = ({ marks }: Household): readonly string[] => [
  ...marks.person,
  ...marks.account,
  ...marks.channel,
];

interface NotFor {
  /** What must be in no answer to them. */
  readonly inAnswer: readonly string[];
  /** What must be in no row or file that their request changes. */
  readonly inChanges: readonly string[];
}

function notFor(caller: Caller, who: Who): NotFor {
  const secrets = HOUSEHOLDS.flatMap(({ marks }) => marks.secret);
  const of = (...households: readonly Household[]): readonly string[] =>
    households.flatMap(({ marks }) => [...marks.person, ...marks.channel]);
  const isAboutAnn = !NOT_ABOUT_A_PERSON.includes(who);
  const ofPeople = {
    // Ann may have a list of both, but a route about one of them has to leave the other one alone.
    owner: who === 'each-their-own' ? of(BEN) : of(CLEO, BEN),
    helper: [...of(CLEO), ...ANN.marks.channel, ...of(BEN)],
    other: of(ANN, CLEO),
    nobody: of(ANN, CLEO, BEN),
    admin: of(ANN, CLEO, BEN),
  }[caller.kind];

  const others = CALLERS.filter((one) => one !== caller);
  const strangers = others.filter(({ kind }) => kind === 'other' || kind === 'admin');
  const helpers = others.filter(({ kind }) => kind === 'helper');
  const accounts = (): {
    readonly toSee: readonly Caller[];
    readonly toChange: readonly Caller[];
  } => {
    // Looking after the accounts is what an admin does. The people in them are not theirs to see.
    if (caller.kind === 'admin' && who === 'admin') return { toSee: [], toChange: [] };
    // Something about Ann can reach all who have to do with her, such as a message.
    const toChange = isAboutAnn ? strangers : others;
    // She knows her helpers, and they know her, but not each other.
    if (caller.kind === 'owner') return { toSee: strangers, toChange };
    if (caller.kind === 'helper') return { toSee: [...strangers, ...helpers], toChange };
    return { toSee: others, toChange: others };
  };
  const { toSee, toChange } = accounts();
  // In the order that says most to whoever reads the message.
  return {
    inAnswer: [...secrets, ...ofPeople, ...accountMarks(toSee)],
    inChanges: [...secrets, ...ofPeople, ...accountMarks(toChange)],
  };
}

function mayHaveNames(its: NotFor, { kind }: Caller, { who, adminSeesNames }: Entry): NotFor {
  if (kind !== 'admin' || who !== 'admin' || adminSeesNames === undefined) return its;
  // A name and a company have the same mark, so the tests of the route have to say what is in the answer.
  const names = HOUSEHOLDS.flatMap(({ things, marks }) => [marks.person[0], things.personId]);
  return { ...its, inAnswer: its.inAnswer.filter((word) => !names.includes(word)) };
}

/** The changes without the jobs that this account asked for, and that now have ended as not allowed. */
function withoutEndedJobs(changes: readonly string[], accountId: string): readonly string[] {
  const jobs = changes
    .filter((change) => change.startsWith('job '))
    .map((change) => ({ change, row: JSON.parse(change.slice(4)) as Record<string, unknown> }));
  const ended = jobs.flatMap(({ change, row: before }) => {
    if (before['state'] !== 'queued' || before['requestedBy'] !== accountId) return [];
    const after = jobs.find(
      ({ row }) =>
        typeof row['finishedAt'] === 'string' &&
        isDeepStrictEqual(row, {
          ...before,
          ...{ state: 'failed', failure: 'not-allowed', finishedAt: row['finishedAt'] },
        }),
    );
    return after === undefined ? [] : [change, after.change];
  });
  return changes.filter((change) => !ended.includes(change));
}

/** The changes without those that a new password of this account makes, by a link. Nothing if it has none. */
function withoutNewPassword({ changes, gone }: Sent, accountId: string): readonly string[] {
  const rows = changes.map((change) => {
    const at = change.indexOf(' ');
    const row = JSON.parse(change.slice(at + 1)) as Record<string, unknown>;
    return { change, table: change.slice(0, at), row, isGone: gone.includes(change) };
  });
  const isNew = ({ table, row, isGone }: (typeof rows)[number]) =>
    table === 'localLogin' && !isGone && row['accountId'] === accountId;
  const [login] = rows.filter(isNew);
  if (login === undefined) return changes;
  const belongs = (each: (typeof rows)[number]): boolean => {
    const { table, row, isGone } = each;
    switch (table) {
      case 'localLogin':
        return isDeepStrictEqual({ ...row, passwordHash: '' }, { ...login.row, passwordHash: '' });
      case 'session':
      case 'accountLink':
        return isGone && row['accountId'] === accountId;
      case 'auditEvent':
        return !isGone && row['action'] === 'link-used' && row['accountId'] === null;
      default:
        return false;
    }
  };
  return rows.filter((each) => !belongs(each)).map(({ change }) => change);
}

const NOT_ABOUT_A_PERSON: readonly Who[] = [
  'anyone',
  'signed-in',
  'each-their-own',
  'whose-it-is',
  'admin',
];

/** The things that each part of a request names. */
type Filled = Readonly<Record<Place['part'], Things>>;

/** What is Ann's, and at these places what is somebody else's. */
function withThese(places: readonly Place[], theirs: Things): Filled {
  const filled = (part: Place['part']): Things => {
    const names = places.filter((place) => place.part === part).map(({ name }) => name);
    return { ...ANN.things, ...Object.fromEntries(names.map((name) => [name, theirs[name]])) };
  };
  return { address: filled('address'), query: filled('query'), body: filled('body') };
}

interface Sent {
  readonly response: LightMyRequestResponse;
  /** Every row and file that is new, gone or another one. */
  readonly changes: readonly string[];
  /** Those of them that are as they were before. */
  readonly gone: readonly string[];
}

async function send(caller: Caller, its: Filled, asked: Asked): Promise<Sent> {
  const { method, entry, stage } = asked;
  const world = await stage.world();
  const browser = world.browserOf(caller);
  const made = <T>(part: T | ((its: Things) => T), things: Things): T =>
    typeof part === 'function' ? (part as (its: Things) => T)(things) : part;
  const address = asked.url.replace(/:(\w+)/g, (_, name: keyof Things) => its.address[name]);
  const query = entry.query && new URLSearchParams(made(entry.query, its.query)).toString();
  const url = query === undefined ? address : `${address}?${query}`;

  const before = await world.contents();
  const response = await browser.ask(method, url, entry.body && made(entry.body, its.body));
  const after = await world.contents();
  const gone = notIn(before, after);
  const changes = [...notIn(after, before), ...gone];
  // What the server counts is in no row: a change that worked can also change what the next one gets.
  const isDone = method !== 'GET' && method !== 'HEAD' && response.statusCode < 400;
  if (isDone || changes.length > 0) await stage.leave();
  return { response, changes, gone };
}

function notIn(these: readonly string[], those: readonly string[]): readonly string[] {
  const known = new Set(those);
  return these.filter((each) => !known.has(each));
}

function wrongStatus(
  { statusCode, body }: LightMyRequestResponse,
  expected: 'yes' | number | NonNullable<Entry['answer']>,
): readonly string[] {
  if (expected === 'yes') {
    if (statusCode >= 200 && statusCode < 300) return [];
    return [`the status has to be a success, and is ${String(statusCode)}: ${body}`];
  }
  const wanted = typeof expected === 'number' ? expected : expected.statusCode;
  if (statusCode !== wanted) {
    return [`the status has to be ${String(wanted)}, and is ${String(statusCode)}`];
  }
  if (typeof expected === 'number' || body === '') return [];
  const isRight = body.includes(`"reason":${JSON.stringify(expected.reason)}`);
  return isRight ? [] : [`the reason has to be ${expected.reason}: ${body}`];
}

function notForThem(
  response: LightMyRequestResponse,
  changes: readonly string[],
  { inAnswer, inChanges }: NotFor,
): readonly string[] {
  const seen = firstIn(response, inAnswer);
  const changed = changes.filter((change) => inChanges.some((word) => change.includes(word)));
  return [
    ...(seen === undefined
      ? []
      : [`the answer has something in it that is not for them: ${nameOf(seen)}`]),
    ...(changed.length === 0
      ? []
      : [`it has changed something that is not theirs: ${placesOf(changed)}`]),
  ];
}

/** The same request with things that do not exist at these places has to get exactly the same answer. */
async function tellsMore(
  caller: Caller,
  response: LightMyRequestResponse,
  places: readonly Place[],
  asked: Asked,
): Promise<readonly string[]> {
  const other = await send(caller, withThese(places, NOTHING), asked);
  if (everythingIn(response) === everythingIn(other.response)) return [];
  return [
    'the answer tells that the thing exists, because the one for a thing that does not is different',
  ];
}

function everythingIn({ statusCode, headers, body }: LightMyRequestResponse): string {
  const { date: _, ...rest } = headers;
  return JSON.stringify([statusCode, rest, body]);
}

const firstIn = (
  response: LightMyRequestResponse,
  words: readonly string[],
): string | undefined => {
  const answer = everythingIn(response);
  return words.find((word) => answer.includes(word));
};

/** Ids say little, so this one says of what it is. A mark says it by itself. */
function nameOf(word: string): string {
  const [name, thing] =
    HOUSEHOLDS.flatMap((its) => [
      ...Object.entries(its.things).map((thing) => [its.name, ...thing] as const),
      [its.name, 'accountId', its.accountId] as const,
    ]).find(([, , id]) => id === word) ?? [];
  return name === undefined ? word : `${String(thing)} of ${name}`;
}

/** The tables, and the files. */
const placesOf = (changes: readonly string[]): string =>
  [...new Set(changes.map((change) => change.split(' ', 1)[0]))].join(', ');
