import { createElement, useState } from 'react';
import {
  ROUTES,
  MAIL_PRESETS,
  checkMailPassword,
  checkMailSettings,
  presetForAddress,
  withoutFieldName,
  type ErrorAnswer,
  type FieldProblem,
  type MailboxAnswer,
  type MailSecurity,
  type MailSettings,
  type PersonAnswer,
} from '@unlisted/core';
import { minutesOf } from '../../auth/refusal.js';
import type { Sent } from '../../server/send.js';
import { useLookAgain } from '../../server/use-look-again.js';
import { useAnswer, useSaving, useServer, type Loaded } from '../../server/use-server.js';
import type { Failure, FieldError } from '../../ui/index.js';
import { NotUsable } from './not-usable.js';
import {
  hasServers,
  isSameMailbox,
  settingsFrom,
  signsInWithAddress,
  typedFrom,
  withReadingHost,
  withSecurity,
  type Typed,
  type Use,
} from './servers.js';
import { texts } from './texts.js';

export type How = 'mailbox' | 'by-hand';
/** The fields by the names that the server has for them. */
export type MailField = 'username' | 'password' | `${Use}.host` | `${Use}.port` | `${Use}.security`;
export type MailErrors = Readonly<Partial<Record<MailField, FieldError>>>;

/** Why it was not saved, when no field is wrong. */
export type MailNo =
  | { readonly what: 'wait'; readonly time: string }
  | { readonly what: 'microsoft' }
  | { readonly what: 'unreadable' }
  | { readonly what: 'server' }
  | { readonly what: 'field'; readonly message: string };

export interface MailboxPart {
  readonly loaded: Loaded<MailboxAnswer>;
  /** Undefined until it is loaded. */
  readonly mailbox: MailboxAnswer | undefined;
  readonly mayChange: boolean;
  /** The address of the letters. */
  readonly address: string;
  readonly how: How;
  readonly choose: (how: How) => void;
  readonly typed: Typed;
  /** The address of the letters says what to sign in with. */
  readonly isUsernameKnown: boolean;
  readonly errors: MailErrors;
  /** Goes up each time that a field turned out wrong after a press. */
  readonly refusals: number;
  readonly no: MailNo | undefined;
  readonly failure: { readonly failure: Failure; readonly title: string } | undefined;
  readonly busy: 'saving' | 'testing' | 'removing' | 'choosing' | undefined;
  /** The form is open. */
  readonly isOpen: boolean;
  /** The form is open although there is a mailbox that can stay as it is. */
  readonly canKeep: boolean;
  /** A password went to the server and is gone from the page. */
  readonly passwordGone: boolean;
  readonly wasRemoved: boolean;
  /** What was chosen here last is saved. */
  readonly wasChosen: boolean;
  /** Asking how the test went has failed the last time. */
  readonly couldNotLook: boolean;
  readonly isUnsaved: boolean;
  /** Letters can go: the test has passed, or somebody chose here to send them by hand. */
  readonly isReady: boolean;
  /** The server has that too. */
  readonly isDone: boolean;
  readonly change: (part: Partial<Typed>) => void;
  readonly changeSecurity: (use: Use, security: MailSecurity) => void;
  readonly changeReadingHost: (host: string) => void;
  readonly open: () => void;
  readonly keep: () => void;
  readonly save: () => void;
  readonly testAgain: () => void;
  readonly readUsualFolders: () => void;
  readonly remove: () => void;
}

type Busy = NonNullable<MailboxPart['busy']>;

/**
 * What the part "Your mailbox" holds. The password is only in `changed`, until it is sent: from then on this
 * page does not know it any more, whatever the server answers.
 */
export function useMailbox(person: PersonAnswer | undefined): MailboxPart {
  const server = useServer();
  const { saving, failure, save: work, forget } = useSaving();
  const params = { personId: person?.id ?? '' };
  const isThere = person?.details !== undefined;
  const loaded = useAnswer(ROUTES.mailbox, isThere ? { params } : undefined);

  /** What came back from a change, until the page has asked once more. */
  const [sent, setSent] = useState<{ readonly answer: MailboxAnswer; readonly after: unknown }>();
  const asked = loaded.state === 'there' ? loaded.answer : undefined;
  const mailbox = sent !== undefined && sent.after === asked ? sent.answer : asked;

  const [chosen, setChosen] = useState<How>();
  const [changed, setChanged] = useState<Partial<Typed>>({});
  const [errors, setErrors] = useState<MailErrors>({});
  const [refusals, setRefusals] = useState(0);
  const [no, setNo] = useState<MailNo>();
  const [doing, setDoing] = useState<Busy>('saving');
  const [isEditing, setIsEditing] = useState(false);
  const [isUnknown, setIsUnknown] = useState(false);
  const [passwordGone, setPasswordGone] = useState(false);
  const [wasRemoved, setWasRemoved] = useState(false);
  const [wasChosen, setWasChosen] = useState(false);

  const address = person?.details?.email ?? '';
  const stored = typedFrom(mailbox?.settings, address);
  const typed: Typed = { ...stored, ...changed };
  const isUsernameKnown = signsInWithAddress(typed.provider, address, stored.username);
  const isUnsaved = (Object.keys(changed) as (keyof Typed)[]).some(
    // A provider that was only looked at is nothing to lose.
    (name) => name !== 'provider' && typed[name] !== stored[name],
  );
  const test = mailbox?.test;
  const isRunning = test?.state === 'running';
  const couldNotLook = useLookAgain(isRunning, loaded.state === 'there' ? loaded.again : undefined);

  const isByHand = mailbox?.sendsByHand === true;
  const how = chosen ?? (isByHand ? 'by-hand' : 'mailbox');
  // Whoever adds somebody new is their owner.
  const isOwner = person === undefined || person.mayDo === 'everything';
  const isWrong = test?.state === 'failed' && test.problem === 'wrong-password';
  const isOpen =
    mailbox !== undefined && !isRunning && (mailbox.state !== 'saved' || isWrong || isEditing);

  const startOver = () => {
    forget();
    setNo(undefined);
    setErrors({});
    setWasRemoved(false);
    setWasChosen(false);
  };

  const change = (part: Partial<Typed>) => {
    forget();
    setNo(undefined);
    // Where no password is taken, none stays behind.
    const isNoneTaken =
      MAIL_PRESETS.find(({ id }) => id === part.provider)?.status === 'unsupported';
    setChanged((before) => ({ ...before, ...part, ...(isNoneTaken ? { password: '' } : {}) }));
    const gone = Object.keys(part).map((name) => FIELD_OF[name as keyof Typed]);
    setErrors((before) =>
      'provider' in part
        ? {}
        : Object.fromEntries(
            Object.entries(before).filter(([name]) => !gone.includes(name as MailField)),
          ),
    );
  };

  /** Says at its field what is wrong, and beside the form what belongs to no field on the page. */
  const showProblems = (problems: readonly FieldProblem[], code: string | undefined): void => {
    const found: Partial<Record<MailField, FieldError>> = {};
    let other: string | undefined;
    const isFilledIn = typed.provider !== 'custom';
    for (const { field, message } of problems) {
      const name = field.replace(/^settings\./, '');
      const sentence = withoutFieldName(message);
      if (!isMailField(name) || (isFilledIn && name.includes('.'))) other ??= message;
      else found[name] ??= code === undefined ? sentence : { sentence, code };
    }
    setErrors(found);
    if (Object.keys(found).length > 0) setRefusals((before) => before + 1);
    else if (other !== undefined) setNo({ what: 'field', message: other });
  };

  /** What to do about a no. Undefined when the page says it by itself. */
  const refused = ({ error, failure: its }: Extract<Sent<unknown>, { ok: false }>) => {
    if (error?.problems !== undefined && error.problems.length > 0) {
      showProblems(error.problems, error.problemCode);
      return undefined;
    }
    const why = whyNot(error);
    if (why === undefined) return its;
    if (why.what === 'server' && error?.reason === 'mail-server-unusable') {
      const name = `${error.details.server}.host` as const;
      if (typed.provider === 'custom' && isOpen && isMailField(name)) {
        setErrors({ [name]: { sentence: createElement(NotUsable), code: 'MAILBOX-10' } });
        setRefusals((before) => before + 1);
        return undefined;
      }
    }
    setNo(why);
    return undefined;
  };

  const store = (answer: MailboxAnswer) => {
    setSent({ answer, after: asked });
    setChanged({});
    setIsEditing(false);
    setPasswordGone(false);
  };

  /**
   * After an answer that did not come from the server, or none: it may have done what was asked all the
   * same, so it says how the mailbox is now.
   */
  const lookWhatIsSo = async (
    isDone: (now: MailboxAnswer) => boolean,
    lost: Failure,
  ): Promise<Failure | undefined> => {
    const now = await server.send(ROUTES.mailbox, { params });
    if (!now.ok) {
      setIsUnknown(true);
      return lost;
    }
    if (isDone(now.answer)) {
      store(now.answer);
      return undefined;
    }
    setSent({ answer: now.answer, after: asked });
    return lost;
  };
  const isAnotherTest = (now: MailboxAnswer) =>
    JSON.stringify(now.test) !== JSON.stringify(mailbox?.test);

  const start = (what: Busy, step: () => Promise<Failure | undefined>) => {
    work(() => {
      startOver();
      setIsUnknown(false);
      setDoing(what);
      return step();
    });
  };

  const save = () => {
    start('saving', async () => {
      const { password } = typed;
      const username = isUsernameKnown ? address : typed.username;
      const settings = checkMailSettings(
        settingsFrom({ ...typed, username }, mailbox?.settings?.mailboxes),
      );
      const secret = checkMailPassword(password);
      // Such a provider wants all of it, and half of one is easily left behind.
      const isHalf =
        hasServers(typed.provider) && username.trim() !== '' && !username.includes('@');
      if (!settings.ok || !secret.ok || isHalf) {
        const problems = [
          ...(isHalf ? [{ field: 'username', message: texts.wholeAddress }] : []),
          ...(settings.ok ? [] : settings.problems),
          ...(secret.ok ? [] : secret.problems),
        ];
        showProblems(problems, undefined);
        return undefined;
      }
      // Before the answer is there, so that it is nowhere on the page from the moment that it is sent.
      setChanged(({ password: _, ...others }) => others);
      setPasswordGone(true);
      const body = { settings: settings.settings, password };
      const answer = await server.send(ROUTES.saveMailbox, { params, body });
      if (!answer.ok) {
        return answer.error === undefined
          ? lookWhatIsSo(isSavedNow(settings.settings), answer.failure)
          : refused(answer);
      }
      store(answer.answer);
      return undefined;
    });
  };
  // Its test is another one too, because the same settings may have been there with another password.
  const isSavedNow = (settings: MailSettings) => (now: MailboxAnswer) =>
    now.settings !== undefined && isSameMailbox(now.settings, settings) && isAnotherTest(now);

  /** Saves it at once, unless a mailbox is there: then it counts only once that one is taken away. */
  const keepChoice = (byHand: boolean) => {
    start('choosing', async () => {
      const answer = await server.send(ROUTES.chooseByHand, { params, body: { byHand } });
      const isSo = (now: MailboxAnswer) =>
        now.state === 'none' && (now.sendsByHand === true) === byHand;
      if (answer.ok) {
        store(answer.answer);
        setWasChosen(isSo(answer.answer));
        return undefined;
      }
      const lost =
        answer.error === undefined ? await lookWhatIsSo(isSo, answer.failure) : refused(answer);
      setWasChosen(answer.error === undefined && lost === undefined);
      // The page shows what is so, and not what somebody wanted.
      setChosen(undefined);
      return lost;
    });
  };

  return {
    loaded,
    mailbox,
    mayChange: isOwner,
    address,
    how,
    choose: (next) => {
      // While a choice is on its way, its answer decides what is there.
      if (saving && doing === 'choosing') return;
      startOver();
      setChosen(next);
      // Nothing that is not on the page any more stays in it.
      setChanged({});
      setIsEditing(false);
      setPasswordGone(false);
      const byHand = next === 'by-hand';
      if (isOwner && mailbox?.state === 'none' && byHand !== isByHand) keepChoice(byHand);
    },
    typed,
    isUsernameKnown,
    errors,
    refusals,
    no,
    failure:
      failure === undefined
        ? undefined
        : {
            failure,
            title: {
              saving: texts.notSaved,
              testing: texts.notTested,
              removing: texts.notDisconnected,
              choosing: texts.notChosen,
              ...(isUnknown ? texts.notKnown : {}),
            }[doing],
          },
    busy: saving ? doing : undefined,
    isOpen,
    canKeep: isOpen && isEditing && mailbox.state === 'saved' && !isWrong,
    passwordGone: passwordGone && typed.password === '',
    wasRemoved,
    wasChosen,
    couldNotLook,
    isUnsaved,
    isReady: how === 'by-hand' ? isThere : test?.state === 'passed',
    isDone: how === 'by-hand' ? isByHand : test?.state === 'passed',
    change,
    changeSecurity: (use, security) => {
      change(withSecurity(typed, use, security));
    },
    changeReadingHost: (host) => {
      change(withReadingHost(typed, host));
    },
    open: () => {
      startOver();
      setIsEditing(true);
    },
    keep: () => {
      startOver();
      setChanged({});
      setIsEditing(false);
      setPasswordGone(false);
    },
    save,
    testAgain: () => {
      start('testing', async () => {
        const answer = await server.send(ROUTES.testMailbox, { params });
        if (!answer.ok) {
          return answer.error === undefined
            ? lookWhatIsSo(isAnotherTest, answer.failure)
            : refused(answer);
        }
        store(answer.answer);
        return undefined;
      });
    },
    readUsualFolders: () => {
      start('testing', async () => {
        const answer = await server.send(ROUTES.saveMailboxesToRead, { params, body: {} });
        if (!answer.ok) {
          return answer.error === undefined
            ? lookWhatIsSo(isAnotherTest, answer.failure)
            : refused(answer);
        }
        store(answer.answer);
        return undefined;
      });
    },
    remove: () => {
      start('removing', async () => {
        const answer = await server.send(ROUTES.removeMailbox, { params });
        const isGone = (now: MailboxAnswer) => now.state === 'none';
        if (!answer.ok && answer.error !== undefined) return refused(answer);
        if (!answer.ok) {
          const failed = await lookWhatIsSo(isGone, answer.failure);
          setWasRemoved(failed === undefined);
          return failed;
        }
        store({
          ...{ state: 'none', settings: undefined, test: { state: 'never' } },
          sendsByHand: true,
        });
        setWasRemoved(true);
        return undefined;
      });
    },
  };
}

function whyNot(error: ErrorAnswer | undefined): MailNo | undefined {
  if (error?.reason === 'wait') return { what: 'wait', time: minutesOf(error.details.seconds) };
  if (error?.statusCode === 429) return { what: 'wait', time: minutesOf(undefined) };
  switch (error?.reason) {
    case 'mail-provider-unsupported':
      return { what: 'microsoft' };
    case 'mail-server-unusable':
      return { what: 'server' };
    case 'unreadable':
      return { what: 'unreadable' };
    default:
      return undefined;
  }
}

const FIELD_OF: Readonly<Record<keyof Typed, MailField | undefined>> = {
  provider: undefined,
  username: 'username',
  password: 'password',
  sendingHost: 'sending.host',
  sendingPort: 'sending.port',
  sendingSecurity: 'sending.security',
  readingHost: 'reading.host',
  readingPort: 'reading.port',
  readingSecurity: 'reading.security',
};
const isMailField = (name: string): name is MailField =>
  Object.values(FIELD_OF).includes(name as MailField);

/** Microsoft's addresses work with no server, whatever provider somebody chooses. */
export const isWithMicrosoft = (address: string): boolean =>
  presetForAddress(address).status === 'unsupported';
