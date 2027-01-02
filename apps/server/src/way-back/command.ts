import {
  ProblemError,
  describeError,
  loginNameOf,
  problemCodeOf,
  type Account,
  type AccountRepository,
  type Links,
  type ProblemCode,
} from '@unlisted/core';
import type { AppConfig } from '../config.js';
import type { Terminal } from '../infrastructure/terminal.js';
import { inParts } from '../in-parts.js';
import { inBrackets, whyUnavailable } from '../what-went-wrong.js';

/** What the command needs of an app that is there already. */
export interface WayBack {
  readonly accounts: Pick<AccountRepository, 'all'>;
  readonly links: Pick<Links, 'make'>;
  readonly close: () => Promise<void>;
}

type Settings = Pick<AppConfig, 'waysToSignIn'>;

export interface WayBackParts<Its extends Settings = Settings> {
  /** What stands behind the command: nothing, or the address of an admin. */
  readonly typed: readonly string[];
  /** The ones of the app. */
  readonly readSettings: () => Its;
  /** Whether others could read in the log of the container what this writes. */
  readonly isInLog: (settings: Its) => boolean;
  /** Opens the database of the app, and never makes one. */
  readonly open: (settings: Its) => Promise<WayBack>;
  readonly terminal: Terminal;
}

const COMMAND = 'node --import tsx apps/server/src/way-back/cli.ts';
const NO_LINK = 'No link was made.';

/** Why there is no link, in the command's own words. */
class NoLink extends Error {
  constructor(
    readonly parts: readonly string[],
    readonly problemCode?: ProblemCode,
  ) {
    super(NO_LINK);
  }
}

/**
 * The way back in for an admin who does not know the password any more, when no other admin is there to help. It
 * shows a link with which they choose a new one. Whoever can start this can read the database and its key too,
 * so it gives nobody more than they have. It answers with the exit code.
 */
export async function runWayBack<Its extends Settings>(parts: WayBackParts<Its>): Promise<0 | 1> {
  const { terminal } = parts;
  try {
    await showLink(parts);
    return 0;
  } catch (error) {
    const { parts: words, problemCode } = error instanceof NoLink ? error : failed(error);
    terminal.write(inParts(words, problemCode));
    return 1;
  }
}

async function showLink<Its extends Settings>(parts: WayBackParts<Its>): Promise<void> {
  const { typed, readSettings, isInLog, terminal } = parts;
  const [name] = typed;
  if (typed.length > 1 || name?.startsWith('-') === true) {
    throw new NoLink([
      `${NO_LINK} This command makes a link with which an admin chooses a new password.`,
      `With several admins, write the address of one behind it:\n${COMMAND} admin@example.org`,
    ]);
  }
  let settings: Its;
  try {
    settings = readSettings();
  } catch (error) {
    if (!(error instanceof ProblemError)) throw error;
    throw new NoLink(
      [
        `${NO_LINK} A setting is missing or wrong, and the command needs the same ones as the app.`,
        asSentence(error.message),
      ],
      error.problemCode,
    );
  }
  if (isInLog(settings)) {
    throw new NoLink(
      [
        `${NO_LINK} It would be in the log of this container, where others could read it.`,
        `Start Unlisted, and run this in its container:\ndocker compose exec unlisted ${COMMAND}`,
      ],
      'SIGNIN-19',
    );
  }
  const { password: withPasswords, service } = settings.waysToSignIn;
  if (!withPasswords) {
    throw new NoLink(
      [
        `${NO_LINK} Signing in with a password is switched off, so a new one would let nobody in.`,
        'If no admin gets in with the sign-in service, take PASSWORD_SIGN_IN out of the settings, start ' +
          'Unlisted again, and run this command once more.',
      ],
      'SIGNIN-19',
    );
  }
  const open = async <Answer>(work: (way: WayBack) => Promise<Answer>): Promise<Answer> => {
    const way = await parts.open(settings).catch((error: unknown) => {
      const { message, problemCode } = whyUnavailable(error);
      throw new NoLink([NO_LINK, asSentence(message)], problemCode);
    });
    try {
      return await work(way);
    } finally {
      // Whatever goes wrong here, the link is made and shown, or the reason is known.
      await way.close().catch(() => undefined);
    }
  };
  // Closed again while somebody thinks, so that nothing of the app waits for them.
  const admins = await open(async ({ accounts }) =>
    (await accounts.all())
      .filter(({ account, hasPassword }) => hasPassword && isActiveAdmin(account))
      .map(({ account }) => account)
      .sort((one, other) => (one.email < other.email ? -1 : 1)),
  );
  if (admins.length === 0) throw noAdmin(service !== undefined);
  const { id: accountId, email } = await chooseOne(admins, name, terminal);
  await open(async ({ links }) => {
    const made = await links.make({ purpose: 'new-password', accountId, by: 'command' });
    if (!made.ok) {
      throw new NoLink(
        [`${NO_LINK} This account has changed in the meantime. Run the command again.`],
        'SIGNIN-19',
      );
    }
    terminal.write(`A link for a new password of ${readable(email)}:`);
    terminal.showLink(made.link);
    terminal.write(
      'Open it in a browser while Unlisted runs, and choose a new password there. It works once, for 1 ' +
        'hour. Whoever has it gets into this account, so show it to nobody.\n\n' +
        'Until you use it, the password of now works. After that only the new one does, and every ' +
        'browser is signed out. An earlier link for a new password of this account does not work any more.',
    );
  });
}

const isActiveAdmin = ({ role, status }: Account): boolean =>
  role === 'admin' && status === 'active';

const noAdmin = (hasService: boolean): NoLink =>
  new NoLink(
    [
      `${NO_LINK} No active admin has a password, so there is none to replace.`,
      'Start Unlisted again. Its log then has a one-time code. With it, you make an admin who has one.',
      ...(hasService
        ? ['An admin of your sign-in service can also sign in there, as before.']
        : []),
    ],
    'SIGNIN-19',
  );

async function chooseOne(
  admins: readonly Account[],
  name: string | undefined,
  terminal: Terminal,
): Promise<Account> {
  const wanted = name === undefined ? undefined : loginNameOf(name);
  const found =
    name === undefined
      ? admins
      : admins.filter(({ email }) => wanted !== undefined && loginNameOf(email) === wanted);
  if (found.length === 0) {
    throw new NoLink(
      [
        `${NO_LINK} There is no active admin with a password who has this address. These are there:`,
        labelsOf(admins).join('\n'),
      ],
      'SIGNIN-19',
    );
  }
  const [only, second] = found;
  if (only !== undefined && second === undefined) return only;
  const labels = labelsOf(found);
  if (!terminal.canAsk) {
    throw new NoLink(
      [
        `${NO_LINK} Several admins have a password:`,
        labels.join('\n'),
        'Write the address of one of them behind the command, such as:\n' +
          `${COMMAND} ${readable(only?.email ?? '')}`,
      ],
      'SIGNIN-19',
    );
  }
  terminal.write(
    `These admins have a password:\n\n${labels.map((label, index) => `  ${String(index + 1)}${label}`).join('\n')}`,
  );
  for (;;) {
    const typed = await terminal.ask(
      'Who needs a new one? Type the number, or press Enter to stop: ',
    );
    if (typed === undefined || typed.trim() === '') throw new NoLink([NO_LINK]);
    const chosen = /^\d+$/.test(typed.trim()) ? found[Number(typed.trim()) - 1] : undefined;
    if (chosen !== undefined) return chosen;
  }
}

/** Only an address, and also the name of somebody who shares it. */
const labelsOf = (admins: readonly Account[]): readonly string[] =>
  admins.map(({ email, displayName }) => {
    const isShared = admins.filter((other) => other.email === email).length > 1;
    return `  ${readable(email)}${isShared ? ` (${readable(displayName)})` : ''}`;
  });

const asSentence = (text: string): string => (text.endsWith('.') ? text : `${text}.`);

/** Without what could change the rest of the terminal. */
const readable = (text: string): string => text.replace(/\p{C}/gu, '');

/** For an error that the command does not expect. Its words could hold a stored value. */
function failed(error: unknown): Pick<NoLink, 'parts' | 'problemCode'> {
  return {
    parts: [
      `That did not work${inBrackets(describeError(error).code)}, and there is no link to show. Run the ` +
        'command again in a moment. Nothing else was changed.',
    ],
    problemCode: problemCodeOf(error),
  };
}
