import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTIONS,
  AuditEntryError,
  checkAuditEntry,
  type NewAuditEntry,
} from './audit-entry.js';

const ID = '3b1f0c5e-7a51-4a0f-8a37-0d6b1c2e3f40';
const OTHER_ID = '0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11';

/** As code without types, or with a wrong cast, could give it. */
const check = (given: Readonly<Record<string, unknown>>): void => {
  const plain = { id: ID, personId: undefined, accountId: undefined, action: 'login', details: {} };
  checkAuditEntry({ ...plain, ...given } as unknown as NewAuditEntry);
};

/** Fails when the entry is accepted, or when the error says anything of it. */
function expectRefused(given: Readonly<Record<string, unknown>>, ...texts: unknown[]): void {
  let error: unknown;
  try {
    check(given);
  } catch (thrown) {
    error = thrown;
  }
  expect(error).toBeInstanceOf(AuditEntryError);
  const shown = inspect(error, { depth: Infinity, showHidden: true });
  for (const text of texts) {
    if (typeof text === 'string' && text !== '') expect(shown).not.toContain(text);
    if (typeof text === 'number' && text > 1) expect(shown).not.toContain(String(text));
  }
}

/** One of each form that a detail can have. */
const FORMS = [
  ['a count', { action: 'batch-approved' }, 'letters', 3],
  ['yes or no', { action: 'autopilot-switched' }, 'on', true],
  ['an id of the app', { action: 'sharing-granted' }, 'account', OTHER_ID],
  ['a reference of upstream', { action: 'letter-skipped' }, 'request', 'req-549c0580'],
  [
    'one of a few fixed words',
    { action: 'more-companies-agreed', details: { workContacts: true, companies: 715 } },
    'startingSet',
    'people-search',
  ],
] as const;

/** What somebody could have typed, or what says more than an entry may. */
const TYPED: readonly (readonly [string, unknown])[] = [
  ['a name', 'Synthetic Name'],
  ['a first name', 'Synthetic'],
  ['a first name in small letters', 'synthetic'],
  ['a mail address', 'someone@example.org'],
  ['a password in small letters, as some mail providers make them', 'abcdefghijklmnop'],
  ['a key in small letters and digits', 'key-abcdef0123456789'],
  ['a password of several words', 'correct-horse-battery'],
  ['a word of the app that belongs elsewhere', 'batch-approved'],
  ['a domain', 'example.org'],
  ['the address of a computer', '192.0.2.1'],
  ['a day', '1980-02-29'],
  ['a phone number', '+61 2 5550 1234'],
  ['only digits', '0491570156'],
  ['a sentence', 'Please delete my data.'],
  ['nothing', ''],
  ['a very long text', 'a'.repeat(1_000_000)],
  ['a text before an id', `someone@example.org ${OTHER_ID}`],
  ['a text after an id', `${OTHER_ID} someone@example.org`],
  ['a line break after an id', `${OTHER_ID}\n`],
  ['an id in capitals', OTHER_ID.toUpperCase()],
  ['an id that is not random', '0c6d3b1e-5f0a-1b7e-9d53-2f6a8f0e1c11'],
  ['another kind of id', '0c6d3b1e-5f0a-4b7e-7d53-2f6a8f0e1c11'],
  ['a text before a reference', 'someone-req-549c0580'],
  ['a text after a reference', 'req-549c0580-someone'],
  ['a number for a phone', 61_491_570_156],
  ['a number for a day', 19_800_229],
  ['the first number that is too large', 100_001],
  ['a part of a number', 0.5],
  ['less than nothing', -1],
  ['no number', Number.NaN],
  ['a number without an end', Infinity],
  ['a number as a text', '3'],
  ['yes as a text', 'true'],
  ['a list with something allowed', [OTHER_ID]],
  ['more details', { letters: 3 }],
  ['nothing at all', null],
  ['a function', (): string => OTHER_ID],
];

describe('[audit-trail] what an entry may hold', () => {
  it.each(FORMS)('is %s where the list says so', (_form, { action, ...more }, name, value) => {
    const others = 'details' in more ? more.details : {};
    expect(() => {
      check({ action, details: { ...others, [name]: value } });
    }).not.toThrow();
  });

  it('is a count from 0 to 100,000', () => {
    for (const letters of [0, 100_000]) {
      expect(() => {
        check({ action: 'batch-approved', details: { letters } });
      }).not.toThrow();
    }
  });

  describe.each(FORMS)('where it has to be %s', (_form, { action, ...more }, name) => {
    const others = 'details' in more ? more.details : {};
    it.each([...TYPED, ['nothing given', undefined] as const])(
      'is not %s, and the error does not repeat it',
      (_what, value) => {
        expectRefused({ action, details: { ...others, [name]: value } }, value);
      },
    );
  });

  it('is nothing but the actions of the list', () => {
    const texts = TYPED.map(([, value]) => value).filter((value) => value !== 'batch-approved');
    // The last ones are there in every object, and a list of one word is a word to JavaScript.
    for (const action of [...texts, 'logins', 'constructor', '__proto__', ['login'], undefined]) {
      expectRefused({ action }, action);
    }
  });

  it('is exactly the details that the list has for the action', () => {
    expectRefused({ details: { reason: 'synthetic' } }, 'reason', 'synthetic');
    expectRefused({ action: 'batch-approved' });
    const letters = 3;
    expectRefused({ action: 'batch-approved', details: { letters, on: true } });
    expectRefused(
      { action: 'batch-approved', details: { letters, 'Synthetic Name': true } },
      'Syn',
    );
    expectRefused({ action: 'batch-approved', details: { letters, ['a'.repeat(5_000)]: 1 } }, 'aa');
    // What an object has from its kind is not saved, so it does not count.
    const inherited = Object.create({ letters }) as object;
    expectRefused({ action: 'batch-approved', details: inherited });
    const many = Object.fromEntries(
      [...Array(1_000).keys()].map((each) => [`a${String(each)}`, 1]),
    );
    expectRefused({ action: 'batch-approved', details: { ...many, letters } });
  });

  it.each([undefined, null, 'text', 7, ['login'], []])(
    'is not %j in place of the details',
    (details) => {
      expectRefused({ details }, details);
    },
  );

  // An entry stays for good, so its size counts.
  it('is never more than 10 details, each with a short name', () => {
    for (const details of Object.values(AUDIT_ACTIONS)) {
      expect(Object.keys(details).length).toBeLessThanOrEqual(10);
      expect(Object.keys(details).filter((name) => !/^[a-z][A-Za-z]{0,29}$/.test(name))).toEqual(
        [],
      );
    }
  });
});

describe.each(['id', 'personId', 'accountId'])('[audit-trail] the %s of an entry', (name) => {
  it('is an id as the app makes them', () => {
    expect(() => {
      check({ [name]: OTHER_ID });
    }).not.toThrow();
    // `RandomUuidGenerator` in the server makes the real ones like this.
    for (let made = 0; made < 100; made += 1) {
      const id = globalThis.crypto.randomUUID();
      expect(() => {
        check({ [name]: id });
      }).not.toThrow();
    }
  });

  it.each(TYPED)('is not %s, and the error does not repeat it', (_what, value) => {
    expectRefused({ [name]: value }, value);
  });
});

it('[audit-trail] an entry can be about nobody and by nobody, but it always has its own id', () => {
  check({ personId: undefined, accountId: undefined });
  expectRefused({ id: undefined });
});
