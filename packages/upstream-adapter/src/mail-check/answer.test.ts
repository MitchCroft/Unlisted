import type { MailProblem } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { meaningOf } from './answer.js';

interface Reply {
  readonly code: number;
  readonly full: boolean;
  readonly limit: boolean;
  readonly by_rules: boolean;
  readonly names_limit: boolean;
}

const reply = (code: number, more: Partial<Reply> = {}): Reply => ({
  code,
  full: false,
  by_rules: false,
  // As upstream has it: each temporary answer, and each that speaks of a limit.
  limit: code >= 400 && code < 500,
  names_limit: false,
  ...more,
});
const YES = reply(250);
const FULL = reply(552, { full: true });
const LIMIT = { limit: true, names_limit: true };
/** Not about the address, and upstream keeps the letter. */
const BY_RULES = { by_rules: true };

const ADDRESSES = [1, 2, 3, 4, 5].map((n) => `privacy@broker-${String(n)}.example.org`);
const askedAbout = (addresses: readonly Reply[]): string[] => ADDRESSES.slice(0, addresses.length);

const LOGIN = { logins: [], password_sent: false };
/** What the script prints when it got to the end. */
const told = (sender: Reply, addresses: readonly Reply[] = []): string =>
  JSON.stringify({ ...LOGIN, step: 'ask', sender, addresses, failure: null });
const failed = (step: string, failure: object, login: object = {}): string =>
  JSON.stringify({ ...LOGIN, ...login, step, sender: null, addresses: [], failure });

describe('[failure-contract] what the answer of a mail server means', () => {
  it.each([
    ['takes the first address', [YES]],
    ['takes one that it passes on, with 251', [reply(251)]],
    ['says that every mailbox is full, which uses up no letter', [FULL, FULL, FULL]],
    ['was asked about nobody', []],
  ])('is no reason to stop when it %s', (_, addresses) => {
    expect(meaningOf(told(YES, addresses), askedAbout(addresses))).toEqual({
      outcome: 'taken',
      refused: [],
    });
  });

  it('names the addresses that it refused before it took one', () => {
    const addresses = [...Array<Reply>(4).fill(reply(550)), YES];
    expect(meaningOf(told(YES, addresses), askedAbout(addresses))).toEqual({
      outcome: 'taken',
      refused: ADDRESSES.slice(0, 4),
    });
  });

  it.each([
    ['refused one because of the sender or its rules', reply(553, BY_RULES)],
    ['put one off', reply(450, { limit: true })],
    ['spoke of a limit', reply(550, LIMIT)],
    ['said that a mailbox is full', FULL],
    ['did not refuse one clearly', reply(252)],
  ])('names only those that it refused as an address when it %s, and then took one', (_, other) => {
    const addresses = [reply(550), other, YES];
    expect(meaningOf(told(YES, addresses), askedAbout(addresses))).toEqual({
      outcome: 'taken',
      refused: ADDRESSES.slice(0, 1),
    });
  });

  const byRules = reply(553, BY_RULES);
  const dead = reply(550);
  const rows: readonly [string, readonly [Reply, readonly Reply[]], MailProblem, number][] = [
    ['refuses the sender', [byRules, []], 'sender-refused', 553],
    ['refuses the sender, and says nothing more', [reply(550), []], 'sender-refused', 550],
    [
      'refuses each address by a rule',
      [YES, [byRules, reply(554, BY_RULES)]],
      'sender-refused',
      553,
    ],
    [
      'refuses one address by a rule, and the other mailbox is full',
      [YES, [FULL, byRules]],
      'sender-refused',
      553,
    ],
    ['refuses each address, one by a rule', [YES, [byRules, dead]], 'addresses-refused', 553],
    [
      'refuses each address, and says nothing more',
      [YES, [reply(550), reply(550)]],
      'addresses-refused',
      550,
    ],
    [
      'refuses one address, and the other mailbox is full',
      [YES, [FULL, dead]],
      'addresses-refused',
      550,
    ],
    [
      'answers with 252, which upstream takes for a refusal',
      [YES, [reply(252)]],
      'addresses-refused',
      252,
    ],
    ['does not take the sender for now', [reply(451), []], 'refused-for-now', 451],
    ['speaks of a limit at the sender', [reply(550, LIMIT), []], 'sending-limit', 550],
    [
      'puts one address off, and refuses the other',
      [YES, [dead, reply(450)]],
      'refused-for-now',
      450,
    ],
    [
      'speaks of a limit at an address',
      [YES, [reply(450), reply(521, LIMIT)]],
      'sending-limit',
      521,
    ],
    ['hangs up at an address', [YES, [dead, reply(421)]], 'refused-for-now', 421],
  ];
  it.each(rows)('stops the send when it %s', (_, [sender, addresses], problem, code) => {
    const asked = askedAbout(addresses);
    const answer = meaningOf(told(sender, addresses), asked);
    expect(answer).toMatchObject({ outcome: 'stopped', problem, code });
    // Upstream keeps the letters to the others, so nobody may take those for missing.
    const refused = asked.filter((_address, at) => {
      const { full, by_rules } = addresses[at] ?? YES;
      return !full && !by_rules;
    });
    expect(answer).toHaveProperty('refused', problem === 'addresses-refused' ? refused : []);
  });

  it.each([
    ['login', { kind: 'refused', reply: reply(535) }, 'wrong-password', 535],
    ['login', { kind: 'refused', reply: reply(534) }, 'wrong-password', 534],
    ['login', { kind: 'refused', reply: reply(530) }, 'wrong-password', 530],
    ['login', { kind: 'refused', reply: reply(538) }, 'wrong-password', 538],
    // Some say so of an account that is closed, or not open for programs.
    ['login', { kind: 'refused', reply: reply(550) }, 'wrong-password', 550],
    ['login', { kind: 'refused', reply: reply(554) }, 'wrong-password', 554],
    ['login', { kind: 'refused', reply: reply(454) }, 'sending-limit', 454],
    ['login', { kind: 'refused', reply: reply(550, LIMIT) }, 'sending-limit', 550],
    // It does not know this way to sign in, and says nothing about the password.
    ['login', { kind: 'refused', reply: reply(500) }, 'server-unreachable', 500],
    ['login', { kind: 'refused', reply: reply(504) }, 'server-unreachable', 504],
    ['login', { kind: 'refused', reply: reply(250) }, 'server-unreachable', 250],
    ['login', { kind: 'not-offered' }, 'server-unreachable', undefined],
    ['connect', { kind: 'refused', reply: reply(554) }, 'server-unreachable', 554],
    ['connect', { kind: 'refused', reply: reply(421) }, 'refused-for-now', 421],
    ['connect', { kind: 'refused', reply: reply(421, LIMIT) }, 'sending-limit', 421],
    ['connect', { kind: 'no-connection', number: 111 }, 'server-unreachable', 111],
    ['connect', { kind: 'no-connection' }, 'server-unreachable', undefined],
    ['connect', { kind: 'certificate' }, 'bad-certificate', undefined],
    ['connect', { kind: 'lost' }, 'server-unreachable', undefined],
    ['ask', { kind: 'lost', number: 104 }, 'server-unreachable', 104],
    ['ask', { kind: 'slow' }, 'server-unreachable', undefined],
    ['ask', { kind: 'too-much' }, 'sender-not-checked', undefined],
    ['ask', { kind: 'refused', reply: reply(500) }, 'sender-not-checked', 500],
    [
      'login',
      { kind: 'other', error: 'UnicodeEncodeError' },
      'sender-not-checked',
      'UnicodeEncodeError',
    ],
  ] as const)('at the step "%s", %j means %s', (step, failure, problem, code) => {
    const answer = meaningOf(failed(step, failure), ADDRESSES);
    expect(answer).toMatchObject({ outcome: 'stopped', problem, refused: [] });
    expect('code' in answer ? answer.code : undefined).toBe(code);
  });

  describe('when the connection ends after an answer', () => {
    const lostAfter = (addresses: readonly Reply[], kind = 'lost'): string =>
      JSON.stringify({
        ...(JSON.parse(told(YES, addresses)) as object),
        failure: { kind },
      });

    it('is that answer, and only for the addresses that it came to', () => {
      const [first] = ADDRESSES;
      expect(meaningOf(lostAfter([dead]), ADDRESSES)).toMatchObject({
        problem: 'addresses-refused',
        code: 550,
        refused: [first],
      });
      expect(meaningOf(lostAfter([FULL, byRules]), ADDRESSES)).toMatchObject({
        problem: 'sender-refused',
        code: 553,
        refused: [],
      });
      expect(meaningOf(lostAfter([reply(450)]), ADDRESSES)).toMatchObject({
        problem: 'refused-for-now',
        code: 450,
        refused: [],
      });
    });

    it.each([
      ['no answer', []],
      ['a full mailbox, which is no refusal', [FULL]],
    ])('is a lost connection after %s, and never a yes', (_, addresses) => {
      expect(meaningOf(lostAfter(addresses), ADDRESSES)).toMatchObject({
        outcome: 'stopped',
        problem: 'server-unreachable',
        refused: [],
      });
    });

    it('is no refusal when the mail server only takes too long, or says too much', () => {
      expect(meaningOf(lostAfter([dead], 'slow'), ADDRESSES)).toMatchObject({
        problem: 'server-unreachable',
        refused: [],
      });
      expect(meaningOf(lostAfter([dead], 'too-much'), ADDRESSES)).toMatchObject({
        problem: 'sender-not-checked',
        refused: [],
      });
    });
  });

  it.each([
    ['each', [dead, reply(550)], 'the mail server refuses each address that it was asked about'],
    [
      'none',
      [reply(252), reply(252)],
      'the mail server took none of the addresses that it was asked about, without a clear refusal',
    ],
    [
      'some',
      [dead, reply(252)],
      'the mail server took none of the addresses that it was asked about, and did not refuse each clearly',
    ],
  ])('says how many it refused clearly: %s', (_, addresses, reason) => {
    expect(meaningOf(told(YES, addresses), askedAbout(addresses))).toMatchObject({
      problem: 'addresses-refused',
      reason,
    });
  });
});

describe('[mail-connection] a mail server that is gone during the sign-in', () => {
  const refusal = reply(535);
  // Some servers name a way to sign in although they do not know it.
  const unknown = reply(504);

  it.each([
    ['refused the first way to sign in', 'lost', [refusal], 'wrong-password', 535],
    ['refused it, and is silent at the second', 'slow', [refusal], 'wrong-password', 535],
    [
      'did not know the first way, and refused the second',
      'lost',
      [unknown, refusal],
      'wrong-password',
      535,
    ],
    [
      'refused the first way, and did not know the second',
      'lost',
      [refusal, unknown],
      'wrong-password',
      535,
    ],
    ['took no login for now', 'lost', [reply(454)], 'sending-limit', 454],
  ] as const)('has said why when it %s', (_, kind, logins, problem, code) => {
    expect(meaningOf(failed('login', { kind }, { logins }), ADDRESSES)).toMatchObject({
      outcome: 'stopped',
      problem,
      code,
      refused: [],
    });
  });

  it.each([
    ['nothing', []],
    ['only that it does not know the first way', [unknown]],
  ])('has most likely got a wrong password when it said %s, and that is no claim', (_, logins) => {
    expect(
      meaningOf(failed('login', { kind: 'lost' }, { logins, password_sent: true }), ADDRESSES),
    ).toEqual({
      outcome: 'stopped',
      problem: 'server-unreachable',
      reason: 'the mail server hung up during the sign-in, most likely because of a wrong password',
      refused: [],
    });
  });

  it.each([
    ['before the sign-in', failed('connect', { kind: 'lost' })],
    ['before it got the password', failed('login', { kind: 'lost' })],
    [
      'before that, and did not know the first way',
      failed('login', { kind: 'lost' }, { logins: [unknown] }),
    ],
    ['after it', failed('ask', { kind: 'lost' }, { password_sent: true })],
    // The first way was refused, and the second one worked.
    [
      'after a second way that worked',
      failed('ask', { kind: 'lost' }, { logins: [refusal], password_sent: true }),
    ],
    ['by being silent', failed('login', { kind: 'slow' }, { password_sent: true })],
  ])('says nothing about the password when it goes %s', (_, output) => {
    const answer = meaningOf(output, ADDRESSES);
    expect(answer).toMatchObject({ problem: 'server-unreachable' });
    expect(JSON.stringify(answer)).not.toContain('password');
  });
});

describe('[failure-contract] an answer that the app does not understand', () => {
  const dead = reply(550);
  const ending = (more: object): string =>
    JSON.stringify({
      ...{ ...LOGIN, step: 'ask', sender: YES, addresses: [dead], failure: null },
      ...more,
    });

  it.each([
    ['nothing', ''],
    ['no JSON', '250 marker'],
    ['another value', '[]'],
    ['an unknown step', ending({ step: 'marker' })],
    ['no answer about the sender', ending({ sender: null, addresses: [] })],
    ['an end before it asked', ending({ step: 'login', sender: null, addresses: [] })],
    ['fewer addresses than it had to ask about', ending({ addresses: [] })],
    ['more addresses than it had to ask about', ending({ addresses: [dead, dead] })],
    ['an unknown failure', failed('ask', { kind: 'marker' })],
    ['a failure with words', failed('ask', { kind: 'other', error: 'marker marker' })],
    ['a code that is none', ending({ sender: { ...YES, code: 1.5 } })],
    ['no list of refused logins', ending({ logins: null })],
    ['words in place of a refused login', ending({ logins: ['marker'] })],
    ['no word about whether the password went', ending({ password_sent: null })],
    ['odd marks', ending({ addresses: [{ ...dead, full: 'marker' }] })],
    ['no word about the rules', ending({ addresses: [{ ...dead, by_rules: undefined }] })],
    // Upstream would take each of these for a refusal, and use up the letter.
    ['a reply without a code', ending({ addresses: [reply(-1)] })],
    ['a reply that asks for more', ending({ addresses: [reply(354)] })],
    ['an odd reply to the sender', ending({ sender: reply(354), addresses: [] })],
    [
      'a yes to the sender that is none for upstream',
      ending({ sender: reply(251), addresses: [] }),
    ],
  ])('is never "refused", and is a reason to stop: %s', (_, output) => {
    const answer = meaningOf(output, ADDRESSES.slice(0, 1));
    expect(answer).toMatchObject({
      outcome: 'stopped',
      problem: 'sender-not-checked',
      refused: [],
    });
    expect(JSON.stringify(answer)).not.toContain('marker');
  });
});
