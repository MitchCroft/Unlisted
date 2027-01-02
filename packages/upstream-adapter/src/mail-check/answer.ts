import type { MailCheckAnswer, MailProblem } from '@unlisted/core';
import { MAIL_WORDS } from '../gateway/failures.js';
import { isRecord, own, type JsonRecord } from '../state/json.js';

/** What the answer means, without how many addresses were left out: the script does not know that. */
export type Meaning =
  | Omit<Extract<MailCheckAnswer, { readonly outcome: 'taken' }>, 'leftOut'>
  | Omit<Extract<MailCheckAnswer, { readonly outcome: 'stopped' }>, 'leftOut'>;

/**
 * What the script printed means. `asked` are the addresses that it had to ask about, in order.
 *
 * A "no" here is one that upstream would hear too, and an answer that upstream takes for a "no" is never
 * a "yes" here. Everything that is not clear is `sender-not-checked`, and not a refusal.
 */
export function meaningOf(output: string, asked: readonly string[]): Meaning {
  const told = read(output);
  if (told === undefined) return NOT_UNDERSTOOD;
  const { step, sender, addresses, failure } = told;
  if (failure !== undefined) {
    // A server that hangs up after its answer has still given it. That is never a yes.
    const answer = failure.kind === 'lost' ? ofAddresses(addresses, asked) : undefined;
    return answer?.outcome === 'stopped' ? answer : ofFailure(told, failure);
  }
  if (step !== 'ask' || sender === undefined) return NOT_UNDERSTOOD;
  if (sender.code !== 250) {
    if (sender.limit) return notForNow([sender]);
    return isRefusal(sender) ? stop('sender-refused', MAIL_WORDS.sender, sender) : ODD;
  }
  const last = addresses.at(-1);
  const isEarlyEnd = last !== undefined && (isYes(last) || last.code === CLOSING);
  const left = asked.length - addresses.length;
  if (left < 0 || (left > 0 && !isEarlyEnd)) return NOT_UNDERSTOOD;
  return ofAddresses(addresses, asked);
}

/** Such as a server that does not answer. The script ended, or was ended, without a word about it. */
export const TOO_SLOW: Meaning = stop(
  'server-unreachable',
  'the mail server takes too long to answer',
);

/** The script ended without an answer: with this exit code or signal, if that is known. */
export const withoutAnswer = (how?: string | number): Meaning =>
  stop('sender-not-checked', 'the check of the mail server ended without an answer', how);

/** Outlook, which upstream refuses before it connects. */
export const TAKES_NO_PASSWORDS: Meaning = stop('server-unreachable', MAIL_WORDS.notOffered);

interface Reply {
  readonly code: number;
  /** The mailbox at the broker is full. Upstream keeps such a letter. */
  readonly full: boolean;
  /** Upstream stops at this answer, and keeps the letter. */
  readonly limit: boolean;
  /** It is about the sender or the mail server's rules, and not the address. Upstream keeps such a letter too. */
  readonly byRules: boolean;
  readonly namesLimit: boolean;
}

type Failure =
  | { readonly kind: 'refused'; readonly reply: Reply }
  | { readonly kind: 'other'; readonly error: string }
  | {
      readonly kind: 'certificate' | 'lost' | 'no-connection' | 'not-offered' | 'slow' | 'too-much';
      readonly number: number | undefined;
    };

const STEPS = ['connect', 'login', 'ask'] as const;
type Step = (typeof STEPS)[number];

/** "Service not available, closing transmission channel" (RFC 5321). */
const CLOSING = 421;
/** It does not know the command, or this way to sign in: RFC 5321 and 4954. That is not about the login. */
const NOT_KNOWN: readonly number[] = [500, 501, 502, 503, 504];

const isYes = ({ code }: Reply): boolean => code === 250 || code === 251;
const isRefusal = ({ code }: Reply): boolean => code >= 500 && code < 600;
const isRefusedLogin = (reply: Reply): boolean =>
  isRefusal(reply) && !NOT_KNOWN.includes(reply.code);
/** Any other yes, or a no. The rest is no answer to a question about an address. */
const isAnswer = (reply: Reply): boolean =>
  (reply.code >= 200 && reply.code < 300) || reply.limit || isRefusal(reply);

function ofAddresses(replies: readonly Reply[], asked: readonly string[]): Meaning {
  if (replies.length === 0 || replies.some(isYes)) {
    return { outcome: 'taken', refused: clearlyRefused(replies, asked) };
  }
  // Upstream keeps a letter to a full mailbox.
  const inDanger = replies.filter(({ full }) => !full);
  const [first] = inDanger;
  if (first === undefined) return { outcome: 'taken', refused: [] };
  if (!inDanger.every(isAnswer)) return ODD;
  if (inDanger.some(({ limit }) => limit)) return notForNow(inDanger.filter(({ limit }) => limit));
  // Nor does it lose any of these, so they are not named.
  if (inDanger.every(({ byRules }) => byRules)) {
    return stop('sender-refused', MAIL_WORDS.sender, first);
  }
  const refused = asked.filter((_, at) => {
    const reply = replies[at];
    return reply !== undefined && !reply.full && !reply.byRules;
  });
  const clear = inDanger.filter(isRefusal).length;
  const none = 'the mail server took none of the addresses that it was asked about';
  const reason =
    clear === inDanger.length
      ? 'the mail server refuses each address that it was asked about'
      : `${none}, ${clear === 0 ? 'without a clear refusal' : 'and did not refuse each clearly'}`;
  return { ...stop('addresses-refused', reason, first), refused };
}

/** Not one that is put off, full, or refused because of the sender: none of that says anything about it. */
const clearlyRefused = (replies: readonly Reply[], asked: readonly string[]): readonly string[] =>
  asked.filter((_, at) => {
    const reply = replies[at];
    return reply !== undefined && isRefusal(reply) && !reply.limit && !reply.full && !reply.byRules;
  });

/** Gmail does this with a wrong password. A lost connection looks the same, so it is only likely. */
const HUNG_UP =
  'the mail server hung up during the sign-in, most likely because of a wrong password';

function ofFailure({ step, logins, passwordSent }: Told, failure: Failure): Meaning {
  const isLogin = step === 'login';
  if (isLogin && (failure.kind === 'lost' || failure.kind === 'slow')) {
    // It refused one way to sign in, and is gone at the next one. The refusal still holds.
    const refusal = logins.find((reply) => reply.limit || isRefusedLogin(reply));
    if (refusal !== undefined) return ofRefusal(step, refusal);
  }
  switch (failure.kind) {
    case 'certificate':
      return stop('bad-certificate', MAIL_WORDS.certificate);
    case 'no-connection':
      return stop('server-unreachable', MAIL_WORDS.noConnection, failure.number);
    case 'lost':
      return stop(
        'server-unreachable',
        isLogin && passwordSent ? HUNG_UP : MAIL_WORDS.lost,
        failure.number,
      );
    case 'not-offered':
      return stop('server-unreachable', MAIL_WORDS.notOffered);
    case 'slow':
      return TOO_SLOW;
    case 'too-much':
      return stop('sender-not-checked', 'the mail server says far more than it was asked');
    case 'other':
      return stop('sender-not-checked', 'the check of the mail server failed', failure.error);
    case 'refused':
      return ofRefusal(step, failure.reply);
  }
}

/** The mail server said no before it was asked about anybody. */
function ofRefusal(step: Step, reply: Reply): Meaning {
  // Python gives this error there only for an answer that it cannot read.
  if (step === 'ask') return { ...ODD, code: reply.code };
  if (reply.limit) {
    return step === 'login'
      ? stop('sending-limit', MAIL_WORDS.loginForNow, reply)
      : notForNow([reply]);
  }
  // Some give 550 for an account that is closed. During a send that is `interrupted`, because upstream's
  // words do not say then that it was about the login.
  return step === 'login' && isRefusedLogin(reply)
    ? stop('wrong-password', MAIL_WORDS.login, reply)
    : stop('server-unreachable', MAIL_WORDS.goOn, reply);
}

function notForNow(replies: readonly Reply[]): Meaning {
  const naming = replies.find(({ namesLimit }) => namesLimit);
  return naming === undefined
    ? stop('refused-for-now', 'the mail server takes no letter for now', replies[0])
    : stop('sending-limit', MAIL_WORDS.limit, naming);
}

function stop(
  problem: MailProblem,
  reason: string,
  from?: Reply | string | number,
): Extract<Meaning, { readonly outcome: 'stopped' }> {
  const code = typeof from === 'object' ? from.code : from;
  return {
    outcome: 'stopped',
    problem,
    reason,
    ...(code === undefined ? {} : { code }),
    refused: [],
  };
}

const NOT_UNDERSTOOD = stop(
  'sender-not-checked',
  'the check of the mail server gave an answer that the app cannot read',
);
const ODD = stop('sender-not-checked', 'the mail server gave an answer that makes no sense there');

interface Told {
  readonly step: Step;
  /** Its answer to each way to sign in that it did not take, in order. */
  readonly logins: readonly Reply[];
  /** Whether the password, or what is made from it, went to the server in the last way that was tried. */
  readonly passwordSent: boolean;
  readonly sender: Reply | undefined;
  readonly addresses: readonly Reply[];
  readonly failure: Failure | undefined;
}

/** Undefined unless all of it is as `check_sender.py` prints it. */
function read(output: string): Told | undefined {
  let told: unknown;
  try {
    told = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (!isRecord(told)) return undefined;
  const step = STEPS.find((each) => each === own(told, 'step'));
  const [logins, sender, addresses, failure] = [
    own(told, 'logins'),
    own(told, 'sender'),
    own(told, 'addresses'),
    own(told, 'failure'),
  ];
  const refusals = readReplies(logins);
  const replies = readReplies(addresses);
  const bySender = sender === null ? undefined : readReply(sender);
  const failed = failure === null ? undefined : readFailure(failure);
  const [passwordSent] = marks(told, 'password_sent');
  if (step === undefined || !refusals || !replies || passwordSent === undefined) return undefined;
  if ((sender !== null && bySender === undefined) || (failure !== null && failed === undefined)) {
    return undefined;
  }
  return {
    ...{ step, logins: refusals, passwordSent },
    ...{ sender: bySender, addresses: replies, failure: failed },
  };
}

function readReplies(value: unknown): readonly Reply[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const replies = (value as readonly unknown[]).map(readReply);
  return replies.every((reply) => reply !== undefined) ? replies : undefined;
}

function readReply(value: unknown): Reply | undefined {
  if (!isRecord(value)) return undefined;
  const code = own(value, 'code');
  const names = ['full', 'limit', 'by_rules', 'names_limit'];
  const [full, limit, byRules, namesLimit] = marks(value, ...names);
  if (typeof code !== 'number' || !Number.isInteger(code)) return undefined;
  if (full === undefined || limit === undefined) return undefined;
  if (byRules === undefined || namesLimit === undefined) return undefined;
  return { code, full, limit, byRules, namesLimit };
}

const marks = (value: JsonRecord, ...names: readonly string[]): (boolean | undefined)[] =>
  names.map((name) => {
    const mark = own(value, name);
    return typeof mark === 'boolean' ? mark : undefined;
  });

function readFailure(value: unknown): Failure | undefined {
  if (!isRecord(value)) return undefined;
  const kind = own(value, 'kind');
  switch (kind) {
    case 'refused': {
      const reply = readReply(own(value, 'reply'));
      return reply && { kind, reply };
    }
    case 'other': {
      const error = own(value, 'error');
      return typeof error === 'string' && /^[a-z]{1,40}$/i.test(error)
        ? { kind, error }
        : undefined;
    }
    case 'certificate':
    case 'lost':
    case 'no-connection':
    case 'not-offered':
    case 'slow':
    case 'too-much': {
      const number = own(value, 'number') ?? undefined;
      if (number !== undefined && typeof number !== 'number') return undefined;
      return { kind, number };
    }
    default:
      return undefined;
  }
}
