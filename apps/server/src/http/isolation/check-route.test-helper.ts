import type { PersonAction } from '@unlisted/core';
import type { LightMyRequestResponse } from 'fastify';
import type { DeclaredRoute } from '../access/route-access.js';
import {
  ANN,
  BEN,
  CALLERS,
  NOTHING,
  type Caller,
  type Household,
  type Things,
} from './callers.test-helper.js';
import type { World, Worlds } from './world.test-helper.js';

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
  /** Why the answer to Ann has nothing in it that is hers, when that is right for a route about a person. */
  readonly showsNothing?: string;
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
  const stage = new Stage(worlds);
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

  constructor(private readonly worlds: Pick<Worlds, 'open'>) {}

  async world(): Promise<World> {
    return (this.current ??= await this.worlds.open());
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
  const { method, url, inAddress, entry } = asked;
  const problems: string[] = [];
  const say = (who: string, found: readonly string[]): void => {
    problems.push(...found.map((problem) => `${method} ${url}, asked by ${who}: ${problem}`));
  };
  for (const caller of CALLERS) say(caller.name, await problemsFor(caller, asked));

  const takesThings = [entry.body, entry.query].some((part) => typeof part === 'function');
  if (takesThings || inAddress.some((name) => name !== 'personId')) {
    say("Ann, with the id of something of Ben's", await problemsWithTheirs(asked));
  }
  return problems;
}

/** The request about Ann, from this one. */
async function problemsFor(caller: Caller, asked: Asked): Promise<readonly string[]> {
  const { method, entry } = asked;
  const { who } = entry;
  const expected = answerFor(caller, who);
  const { response, changes } = await send(caller, ANN.things, asked);
  const problems = [
    ...wrongStatus(response, expected === 'yes' ? (entry.answer ?? 'yes') : expected),
    ...notForThem(response, changes, notFor(caller, who)),
  ];
  if (expected !== 'yes') {
    if (changes.length > 0) {
      problems.push(`it was refused, and has changed something: ${placesOf(changes)}`);
    }
    if (expected === 404) problems.push(...(await tellsMore(caller, response, NOTHING, asked)));
    return problems;
  }
  if (who === 'anyone' || who === 'signed-in') {
    const about = firstIn(response, [ANN, BEN].flatMap(everythingOf));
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

/** Ann asks about herself, but with the ids of Ben's things. That has to be as if they did not exist. */
async function problemsWithTheirs(asked: Asked): Promise<readonly string[]> {
  const ann = CALLERS.find(({ kind }) => kind === 'owner');
  if (ann === undefined) throw new Error('Ann is not there');
  const { personId } = ANN.things;
  const { response, changes } = await send(ann, { ...BEN.things, personId }, asked);
  const isInAddress = asked.inAddress.some((name) => name !== 'personId');
  return [
    ...(isInAddress ? wrongStatus(response, 404) : []),
    ...notForThem(response, changes, notFor(ann, asked.entry.who)),
    ...(await tellsMore(ann, response, { ...NOTHING, personId }, asked)),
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

/** What must be in no answer to this one, and in no row that their request changes. */
function notFor(caller: Caller, who: Who): readonly string[] {
  const secrets = [...ANN.marks.secret, ...BEN.marks.secret];
  const ofOthers = (): readonly string[] => {
    switch (caller.kind) {
      case 'owner':
        return everythingOf(BEN);
      case 'helper':
        return [...ANN.marks.channel, ...everythingOf(BEN)];
      case 'other':
        return everythingOf(ANN);
      case 'nobody':
        return [ANN, BEN].flatMap(everythingOf);
      case 'admin':
        return [ANN, BEN].flatMap((one) =>
          // Looking after the accounts is what an admin does. The people in them are not theirs to see.
          who === 'admin' ? [...one.marks.person, ...one.marks.channel] : everythingOf(one),
        );
    }
  };
  // In the order that says most to whoever reads the message.
  return [...secrets, ...ofOthers()];
}

interface Sent {
  readonly response: LightMyRequestResponse;
  /** Every row and file that is new, gone or another one. */
  readonly changes: readonly string[];
}

async function send(caller: Caller, its: Things, asked: Asked): Promise<Sent> {
  const { method, entry, stage } = asked;
  const world = await stage.world();
  const browser = await world.browserOf(caller);
  const made = <T>(part: T | ((its: Things) => T)): T =>
    typeof part === 'function' ? (part as (its: Things) => T)(its) : part;
  const address = asked.url.replace(/:(\w+)/g, (_, name: keyof Things) => its[name]);
  const query = entry.query && new URLSearchParams(made(entry.query)).toString();
  const url = query === undefined ? address : `${address}?${query}`;

  const before = await world.contents();
  const response = await browser.ask(method, url, entry.body && made(entry.body));
  const after = await world.contents();
  const changes = [...notIn(after, before), ...notIn(before, after)];
  // What the server counts is in no row: a change that worked can also change what the next one gets.
  const isDone = method !== 'GET' && method !== 'HEAD' && response.statusCode < 400;
  if (isDone || changes.length > 0) await stage.leave();
  return { response, changes };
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
  words: readonly string[],
): readonly string[] {
  const seen = firstIn(response, words);
  const changed = changes.filter((change) => words.some((word) => change.includes(word)));
  return [
    ...(seen === undefined
      ? []
      : [`the answer has something in it that is not for them: ${nameOf(seen)}`]),
    ...(changed.length === 0
      ? []
      : [`it has changed something that is not theirs: ${placesOf(changed)}`]),
  ];
}

/** The same request about things that do not exist has to get exactly the same answer. */
async function tellsMore(
  caller: Caller,
  response: LightMyRequestResponse,
  nothing: Things,
  asked: Asked,
): Promise<readonly string[]> {
  const other = await send(caller, nothing, asked);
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
    [ANN, BEN]
      .flatMap((its) => [
        ...Object.entries(its.things).map((thing) => [its.name, ...thing] as const),
        [its.name, 'accountId', its.accountId] as const,
      ])
      .find(([, , id]) => id === word) ?? [];
  return name === undefined ? word : `${String(thing)} of ${name}`;
}

/** The tables, and the files. */
const placesOf = (changes: readonly string[]): string =>
  [...new Set(changes.map((change) => change.split(' ', 1)[0]))].join(', ');
