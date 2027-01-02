import { describe, expect, expectTypeOf, it } from 'vitest';
import { EVENT_SEVERITY } from '../events/events.js';
import { MAIL_PRESETS } from '../mail/mail-presets.js';
import { ROUTES, checkShape, placeListOf, type AnswerOf, type Asks } from './index.js';
import type { Refusals } from './errors.js';
import type { Route } from './route.js';
import type { SignOutAtService } from './signing-in.js';
import type { Schema, Shape } from './shape.js';

const routes: readonly (readonly [string, Route])[] = Object.entries(ROUTES);
const inputs = routes.flatMap(([name, { body, query }]) => [
  ...(body === undefined ? [] : [[`${name} body`, body] as const]),
  ...(query === undefined ? [] : [[`${name} query`, query] as const]),
]);

/** Something that fits, with every field and one item in each list. */
function exampleOf(schema: Schema): unknown {
  switch (schema.type) {
    case 'string':
      return schema.enum?.[0] ?? 'x'.repeat(schema.minLength ?? 0);
    case 'integer':
      return schema.minimum;
    case 'boolean':
      return true;
    case 'array':
      return [exampleOf(schema.items)];
    case 'object':
      return Object.fromEntries(
        Object.entries(schema.properties).map(([name, field]) => [name, exampleOf(field)]),
      );
  }
}

/** The example again and again, each time with one thing wrong. */
function* wrongOnes(schema: Schema): Generator<readonly [string, unknown]> {
  const good = exampleOf(schema);
  yield ['null', null];
  yield ['another kind', schema.type === 'boolean' ? 'true' : true];
  if (schema.type === 'string') {
    yield ['too long', 'x'.repeat((schema.maxLength ?? 0) + 1000)];
  } else if (schema.type === 'integer') {
    yield ['a text', String(schema.minimum)];
    yield ['too large', schema.maximum + 1];
    yield ['too small', schema.minimum - 1];
  } else if (schema.type === 'array') {
    yield ['too many', Array(schema.maxItems + 1).fill(exampleOf(schema.items))];
    for (const [what, item] of wrongOnes(schema.items)) yield [`item: ${what}`, [item]];
  } else if (schema.type === 'object') {
    const fields = good as Readonly<Record<string, unknown>>;
    yield ['one more field', { ...fields, extra: 'x' }];
    for (const [name, field] of Object.entries(schema.properties)) {
      if (schema.required.includes(name)) {
        const { [name]: _, ...others } = fields;
        yield [`without ${name}`, others];
      }
      for (const [what, value] of wrongOnes(field)) {
        yield [`${name}: ${what}`, { ...fields, [name]: value }];
      }
    }
  }
}

describe('[http-messages] what the routes take', () => {
  it.each(inputs)('%s: takes what fits, and refuses each single mistake', (_, shape) => {
    expect(checkShape(shape, exampleOf(shape.schema))).toMatchObject({ ok: true });
    for (const [what, value] of wrongOnes(shape.schema)) {
      expect(checkShape(shape, value).ok, what).toBe(false);
    }
  });

  it('has a limit for every text and every list', () => {
    const inside = (schema: Schema): readonly Schema[] => [
      schema,
      ...(schema.type === 'array' ? inside(schema.items) : []),
      ...(schema.type === 'object' ? Object.values(schema.properties).flatMap(inside) : []),
    ];
    for (const [name, shape] of inputs) {
      for (const part of inside(shape.schema)) {
        if (part.type === 'string') expect(part.maxLength ?? part.enum, name).toBeDefined();
        if (part.type === 'array') expect(part.maxItems, name).toBeLessThanOrEqual(2000);
      }
    }
  });

  it('takes the settings of every mail preset, and every kind of event', () => {
    for (const preset of MAIL_PRESETS) {
      if (preset.status !== 'supported' || preset.servers === undefined) continue;
      const settings = { username: 'zoe@example.org', ...preset.servers };
      const body = { settings, password: 'made up' };
      expect(checkShape(ROUTES.saveMailbox.body, body)).toMatchObject({ ok: true });
    }
    const kinds = Object.keys(EVENT_SEVERITY);
    expect(checkShape(ROUTES.chooseForChannel.body, { kinds })).toMatchObject({ ok: true });
  });

  it('gives callers the type of what goes in and what comes out', () => {
    expectTypeOf<Asks<typeof ROUTES.markMessage>>().branded.toEqualTypeOf<{
      readonly params: { readonly messageId: string };
      readonly body: { readonly as: 'read' | 'unread' };
    }>();
    expectTypeOf<Asks<typeof ROUTES.request>['params']>().branded.toEqualTypeOf<
      Readonly<Record<'personId' | 'ref', string>>
    >();
    expectTypeOf<Asks<typeof ROUTES.signOut>>().toEqualTypeOf<unknown>();
    expectTypeOf<AnswerOf<typeof ROUTES.makeFirstAdmin>>().toEqualTypeOf<undefined>();
    expectTypeOf<AnswerOf<typeof ROUTES.signOut>>().toEqualTypeOf<SignOutAtService | undefined>();
  });
});

describe('[http-messages] the list of routes', () => {
  it('has each method and address once, under /api', () => {
    const addresses = routes.map(([, { method, url }]) => `${method} ${url.replace(/:\w+/g, ':')}`);
    expect(new Set(addresses).size).toBe(addresses.length);
    for (const [name, { url }] of routes) expect(url, name).toMatch(/^\/api(\/:?[a-zA-Z-]+)+$/);
  });

  it('[isolation-rule-2] names a right for each route of a person, and a person for each right', () => {
    for (const [name, { url, access }] of routes) {
      expect(typeof access === 'object', name).toBe(url.includes('/:personId'));
    }
  });

  it('[isolation-rule-2] lets nobody change anything who may only look, but for one that asks again', () => {
    const changing = routes.filter(
      ([, { method, access }]) =>
        method !== 'GET' && typeof access === 'object' && access.person === 'view',
    );
    expect(changing.map(([name]) => name)).toEqual(['takeBackConsent']);
  });

  it('[isolation-rule-2] keeps for the owner what a helper may not do yet', () => {
    const forOwner = routes.filter(([, { ownerOnly }]) => ownerOnly);
    expect(forOwner.map(([name]) => name).sort()).toEqual([
      'agree',
      'chooseByHand',
      'chooseReplyTexts',
      'chooseTextsKeptFor',
      'lookedMyself',
      'personTrail',
      'removeMailbox',
      'saveMailbox',
      'saveMailboxesToRead',
      'sayWhatCounts',
      'sayWhatWent',
      'sayWhichWent',
      'sendLetters',
      'setAsideLetters',
      'testMailbox',
    ]);
  });

  it.each([
    [
      'sendLetters',
      {
        ...{ listVersion: 'v', basedOn: 1, consent: 'c', mailbox: 'm' },
        ...{ letters: [{ ref: 'r' }], setAside: [] },
      },
    ],
    ['setAsideLetters', { letters: [{ ref: 'r' }] }],
    ['markLetterSent', { ref: 'r' }],
    ['sayWhatWent', { letters: [{ ref: 'r' }], said: 'went' }],
    ['sayWhichWent', { went: [{ ref: 'r' }], didNotGo: [], cannotTell: [] }],
    ['sayWhatCounts', { sendAgain: [{ ref: 'r' }], countAsSent: [] }],
    ['sayFormSubmitted', {}],
    ['reportForm', { problem: 'broken' }],
  ] as const)('[review-approve] %s has to say what was on the screen', (name, body) => {
    const shape: Shape<unknown> = ROUTES[name].body;
    expect(checkShape(shape, body)).toMatchObject({
      ok: false,
      problems: [{ field: expect.stringMatching(/fingerprint$|^sendId$/) as string }],
    });
  });

  it('[review-approve] takes no approval that does not say for which agreement and mailbox', () => {
    const body = { listVersion: 'v', basedOn: 1, letters: [], setAside: [] };
    expect(checkShape(ROUTES.sendLetters.body, body)).toMatchObject({
      ok: false,
      problems: [{ field: 'consent' }, { field: 'mailbox' }],
    });
  });

  it('[review-approve] takes a yes to a second letter only beside one that is to go', () => {
    const letter = { ref: 'r', fingerprint: 'f', mayArriveTwice: true };
    const body = { listVersion: 'v', basedOn: 1, consent: 'c', mailbox: 'm' };
    const check = (letters: object[], setAside: object[]) =>
      checkShape(ROUTES.sendLetters.body, { ...body, letters, setAside }).ok;
    expect([check([letter], []), check([], [letter])]).toEqual([true, false]);
  });

  it('[review-approve] takes no list of letters that went without those that did not', () => {
    const one = [{ ref: 'r' }];
    const { body } = ROUTES.sayWhichWent;
    expect(checkShape(body, { sendId: 's', went: one })).toMatchObject({
      ok: false,
      problems: [{ field: 'didNotGo' }, { field: 'cannotTell' }],
    });
    expect(checkShape(body, { sendId: 's', went: one, didNotGo: [], cannotTell: [] }).ok).toBe(
      true,
    );
  });

  it('[review-approve] takes no list of letters that go again without those that count as sent', () => {
    const one = [{ ref: 'r' }];
    const { body } = ROUTES.sayWhatCounts;
    expect(checkShape(body, { sendId: 's', sendAgain: one })).toMatchObject({
      ok: false,
      problems: [{ field: 'countAsSent' }],
    });
    expect(checkShape(body, { sendId: 's', countAsSent: one })).toMatchObject({
      ok: false,
      problems: [{ field: 'sendAgain' }],
    });
    expect(checkShape(body, { sendId: 's', sendAgain: [], countAsSent: one }).ok).toBe(true);
  });

  it('says of each route with a list of hundreds of letters that it takes more than others', () => {
    const long = routes.filter(([, { takesLongLists }]) => takesLongLists === true);
    expect(long.map(([name]) => name).sort()).toEqual([
      'sayWhatCounts',
      'sayWhatWent',
      'sayWhichWent',
      'sendLetters',
      'setAsideLetters',
    ]);
  });

  it('is open to strangers only for signing in, and for whoever has a link', () => {
    const open = routes.filter(([, { access }]) => access === 'public');
    expect(open.map(([name]) => name)).toEqual([
      'door',
      'signIn',
      'makeFirstAdmin',
      'beginAtService',
      'whoWaits',
      'connectAndSignIn',
      'lookAtLink',
      'acceptInvitation',
      'usePasswordLink',
    ]);
  });
});

type Plain = string | number | boolean | null | undefined;
/** Every name of a field, at any depth. What could hide one, or cannot cross as JSON, has a name too. */
type NamesIn<T> = unknown extends T
  ? 'unknown, which could be a token'
  : T extends Plain
    ? never
    : T extends Date
      ? 'Date, which hides a token'
      : T extends readonly (infer Item)[]
        ? NamesIn<Item>
        : (keyof T & string) | { [K in keyof T]-?: NamesIn<T[K]> }[keyof T];
type Secretive<Name extends string> =
  | Extract<
      Name,
      'key' | `${string}Key` | `${string}Key${Capitalize<string>}` | `key${Capitalize<string>}`
    >
  | (Name extends Name
      ? Lowercase<Name> extends `${string}${'password' | 'token' | 'secret' | 'credential'}${string}`
        ? Name
        : never
      : never);

type AnswerName = {
  [K in keyof typeof ROUTES]: NamesIn<AnswerOf<(typeof ROUTES)[K]>>;
}[keyof typeof ROUTES];

describe('[admin-role] the routes for admins', () => {
  it('are exactly those below /api/admin/, so an address never says something else than the rule', () => {
    for (const [name, { url, access }] of routes) {
      expect(access === 'admin', name).toBe(url.startsWith('/api/admin/'));
    }
    expect(routes.some(([, { access }]) => access === 'admin')).toBe(true);
  });
});

describe('[isolation-rule-6] nothing secret in any answer', () => {
  it('has no field for a password, a token or a key: the type check fails otherwise', () => {
    // Those say whether the page has a field for it, and whether there is one to change or to choose.
    type YesOrNo = 'takesPasswords' | 'canChangePassword' | 'firstPassword';
    type OwnService = NonNullable<AnswerOf<typeof ROUTES.ownService>['service']>;
    expectTypeOf<OwnService['firstPassword']>().toEqualTypeOf<
      'after-sign-in' | 'now' | undefined
    >();
    expectTypeOf<Secretive<Exclude<AnswerName, YesOrNo>>>().toBeNever();
    expectTypeOf<
      AnswerOf<typeof ROUTES.whoIsSignedIn>['canChangePassword']
    >().toEqualTypeOf<boolean>();
    expectTypeOf<AnswerOf<typeof ROUTES.door>['takesPasswords']>().toEqualTypeOf<boolean>();
    expectTypeOf<
      AnswerOf<typeof ROUTES.signInSettings>['takesPasswords']
    >().toEqualTypeOf<boolean>();
    expectTypeOf<Secretive<NamesIn<Refusals>>>().toBeNever();
  });

  it('has a link that lets somebody in only for the admin who has just made it', () => {
    type WithLink = {
      [K in keyof typeof ROUTES]: 'link' extends NamesIn<AnswerOf<(typeof ROUTES)[K]>> ? K : never;
    }[keyof typeof ROUTES];
    // In the audit trail it is the id of the link, with which nobody gets in.
    expectTypeOf<WithLink>().toEqualTypeOf<
      'invite' | 'makePasswordLink' | 'personTrail' | 'ownTrail'
    >();
  });

  it('would notice one, however deep it is', () => {
    type Bad = { a: { mailPassword: string }[] } | { b?: { brokerKey: string } | undefined };
    expectTypeOf<Secretive<NamesIn<Bad>>>().toEqualTypeOf<'mailPassword' | 'brokerKey'>();
    expectTypeOf<Secretive<NamesIn<{ body: unknown }>>>().not.toBeNever();
    expectTypeOf<Secretive<NamesIn<{ at: Date }>>>().not.toBeNever();
    // It has seen the answers at all.
    expectTypeOf<'fingerprint' | 'needsFirstAdmin' | 'port'>().toExtend<AnswerName>();
  });
});

describe('[http-messages] places', () => {
  it('become the list that the checks of core need', () => {
    const place = {
      place: 'spain',
      name: 'Spain',
      countries: ['ES'],
      hasLetters: true,
      law: undefined,
      reminderAfterDays: 30,
      localCompanies: { byEmail: 1, byForm: 0 },
      companies: { peopleSearch: 1, all: 2, allWithWorkContacts: 3 },
    };
    const countries = [{ code: 'ES', name: 'Spain', otherNames: [] }];
    expect(placeListOf({ places: [place], countries, regions: [] })).toEqual({
      places: [{ key: 'spain', countries: ['ES'] }],
      countries,
      regions: [],
    });
  });
});
