import type { AccessService, Actor } from '../access/authorise.js';
import { asAuditEntryId, type NewAuditEntry } from '../audit/audit-entry.js';
import type { CredentialStore, MailConnection } from '../credentials/credential-store.js';
import { Secret } from '../credentials/secret.js';
import { describeError } from '../errors/describe-error.js';
import type { MailboxAnswer, MailboxTest } from '../http/mailbox.js';
import type { FieldProblem } from '../http/shape.js';
import type { AccountId, PersonId } from '../ids.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import { OneAtATime } from '../limits/one-at-a-time.js';
import { checkMailPassword } from '../mail/mail-password.js';
import { presetForAddress } from '../mail/mail-presets.js';
import type { MailServerAnswer, MailServerCheck } from '../mail/mail-server-check.js';
import { checkMailSettings, type MailSettings } from '../mail/mail-settings.js';
import { FIELD_NAMES, OWN_PORT } from '../mail/strings.js';
import type { People } from '../people/people.js';
import type { AuditRepository } from '../ports/audit-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type { OpenJobs } from '../ports/open-jobs.js';
import { UnreadablePersonError, type PersonRepository } from '../ports/person-repository.js';
import type { Timers } from '../ports/timers.js';
import { mailProblemCode } from '../problems/mail-problems.js';
import type { ProblemCode } from '../problems/problems.js';
import { connectedSettings, needsPassword, settingsOf } from './connected-mailbox.js';
import { NOT_TESTED, readMailTest, storeMailTest } from './mail-test-result.js';
import { MailboxTries } from './mailbox-tries.js';

/** Puts the test of a mailbox into the queue. `JobQueue` does. */
export interface QueuesTests {
  add(
    actor: Actor,
    personId: PersonId,
    kind: 'test_mailbox',
    about: JobArguments,
  ): Promise<{ readonly queued: boolean; readonly reason?: string }>;
}

export interface MailboxesParts {
  readonly access: Pick<AccessService, 'authorise'>;
  readonly people: Pick<People, 'find'>;
  readonly repository: Pick<PersonRepository, 'find' | 'rememberByHand'>;
  readonly store: CredentialStore;
  readonly mailServers: Pick<MailServerCheck, 'check'>;
  readonly openJobs: OpenJobs;
  readonly queue: QueuesTests;
  /** Gets an entry for each change that was saved, and never what was changed. */
  readonly audit: Pick<AuditRepository, 'add'>;
  readonly ids: IdGenerator;
  readonly timers: Timers;
  readonly logger: Logger;
  /** Those of the app and its database. No mailbox may use them: a job could reach the app there. */
  readonly ownPorts: readonly number[];
}

type WhoMayNot = 'no_such_person' | 'no_access' | 'insufficient_right' | 'only-the-owner';

export type MailboxRefusal =
  | { readonly ok: false; readonly reason: WhoMayNot | 'unreadable' | 'no-mailbox' }
  | {
      readonly ok: false;
      readonly reason: 'invalid';
      /** By the names that were sent. None of them repeats what was typed. */
      readonly problems: readonly FieldProblem[];
      readonly problemCode?: ProblemCode;
    }
  | {
      readonly ok: false;
      readonly reason: 'mail-provider-unsupported';
      /** Why, and what to do instead. */
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly reason: 'mail-server-unusable';
      readonly server: 'sending' | 'reading';
      readonly message: string;
    }
  /** Another try can be after so many seconds. */
  | { readonly ok: false; readonly reason: 'too-often'; readonly seconds: number };

export type MailboxResult = { readonly ok: true; readonly mailbox: MailboxAnswer } | MailboxRefusal;

/**
 * Somebody who saves a mailbox gets the same words for a name that nobody knows and for a server that is not
 * allowed, and could still tell them apart by how long the look took. So that answer comes only after a whole
 * number of these.
 */
export const REFUSAL_STEP_MS = 3_000;

/**
 * The mailbox of a person, for requests. Everything about it that somebody can ask or change goes through
 * here, and it asks who may do that first: those who manage a person see it, and only the owner changes it.
 *
 * A password goes in and never comes out: this has no `CredentialReader`. What is saved is saved before it
 * is tested, and the test is a job, which gets only the id of the mailbox.
 */
export class Mailboxes {
  private readonly tries: MailboxTries;
  /** Names are looked up in few places, and one account must not take them all. */
  private readonly lookups = new OneAtATime<AccountId>();
  /** Whose test is on its way into the queue at this moment. */
  private readonly starting = new Set<PersonId>();

  constructor(private readonly parts: MailboxesParts) {
    this.tries = new MailboxTries(parts.timers);
  }

  async find(actor: Actor, personId: PersonId): Promise<MailboxResult> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return refused(decision.reason);
    return this.answer(personId);
  }

  /** Whether the mailbox that is saved now has passed its test. Ask it once somebody may see the person. */
  async isConnected(personId: PersonId): Promise<boolean> {
    const mailbox = await this.only(personId);
    return mailbox !== undefined && connectedSettings(mailbox) !== undefined;
  }

  /**
   * Whether the owner sends every letter by hand, so that no mailbox is missing. Somebody who has a mailbox does
   * not, whatever they chose before. Ask it once somebody may see the person.
   */
  async sendsByHand(personId: PersonId): Promise<boolean> {
    return (await this.only(personId)) === undefined && (await this.choseByHand(personId));
  }

  /** Saves the settings and the password together, in place of what was there, and starts a test. */
  async save(
    actor: Actor,
    personId: PersonId,
    given: { readonly settings: unknown; readonly password: string },
  ): Promise<MailboxResult> {
    const { people, store } = this.parts;
    const not = await this.whyNot(actor, personId);
    if (not !== undefined) return not;
    const checked = this.check(given);
    if (!checked.ok) return checked;
    const { settings } = checked;

    const found = await people.find(actor, personId);
    if (!found.ok) return found.reason === 'unreadable' ? refused('unreadable') : gone();
    for (const address of [found.person.profile?.email ?? '', settings.username]) {
      const preset = presetForAddress(address);
      if (preset.status === 'unsupported') {
        return { ok: false, reason: 'mail-provider-unsupported', message: preset.reason };
      }
    }

    // From here on names are looked up and servers are asked, also when nothing is saved in the end.
    const tooOften = this.takeTry(actor, personId);
    if (tooOften !== undefined) return tooOften;
    const usable = await this.lookups.run(actor.accountId, () => this.look(settings));
    if (!usable.usable) {
      const { use: server, message } = usable;
      return { ok: false, reason: 'mail-server-unusable', server, message };
    }

    const { mailbox, isNew } = await store.saveOnlyMailbox({
      personId,
      kind: 'smtp-imap',
      preset: undefined,
      settings,
      secret: new Secret(given.password),
    });
    // The entry about the mailbox says it. Would this fail, the mailbox still counts for more.
    await this.parts.repository.rememberByHand(personId, false);
    await this.note(actor, personId, isNew ? CONNECTED : CHANGED);
    await this.startTest(actor, mailbox);
    return this.answer(personId);
  }

  /**
   * Changes only which mailboxes are read. No server and no name to log in with can change here, so nobody
   * needs the password for it.
   */
  async changeMailboxesToRead(
    actor: Actor,
    personId: PersonId,
    names: readonly string[] | undefined,
  ): Promise<MailboxResult> {
    const not = await this.whyNot(actor, personId);
    if (not !== undefined) return not;
    const mailbox = await this.only(personId);
    if (mailbox === undefined) return refused('no-mailbox');
    const before = settingsOf(mailbox);
    // It cannot be used as it is, and the answer says that all of it has to be entered again.
    if (before === undefined) return this.answer(personId);
    const { mailboxes: _, ...rest } = before;
    const checked = checkMailSettings({ ...rest, ...(names && { mailboxes: names }) });
    if (!checked.ok) return { ok: false, reason: 'invalid', problems: checked.problems };
    const { mailboxes } = checked.settings;
    if (JSON.stringify(mailboxes) === JSON.stringify(before.mailboxes)) {
      return this.answer(personId);
    }

    const canTest = !needsPassword(mailbox);
    const tooOften = canTest ? this.takeTry(actor, personId) : undefined;
    if (tooOften !== undefined) return tooOften;
    const { refused: count } = readMailTest(mailbox.lastTest);
    const lastTest = canTest
      ? mailbox.lastTest && storeMailTest({ ...NOT_TESTED, refused: count }, mailbox.lastTest.at)
      : mailbox.lastTest;
    if (await this.parts.store.changeMailboxesToRead(mailbox, { mailboxes, lastTest })) {
      await this.note(actor, personId, CHANGED);
      if (canTest) await this.startTest(actor, mailbox);
    }
    // Otherwise it was saved again or removed at this moment, and the answer shows what is there now.
    return this.answer(personId);
  }

  /** Tests what is saved once more. Does nothing while a test is on, or when only a new password helps. */
  async test(actor: Actor, personId: PersonId): Promise<MailboxResult> {
    const not = await this.whyNot(actor, personId);
    if (not !== undefined) return not;
    const mailbox = await this.only(personId);
    if (mailbox === undefined) return refused('no-mailbox');
    const isOn = await this.isTesting(personId);
    if (isOn || needsPassword(mailbox) || settingsOf(mailbox) === undefined) {
      return this.answer(personId);
    }
    // Asked again, because another press can have come this far in the meantime.
    if (!this.starting.has(personId)) {
      const tooOften = this.takeTry(actor, personId);
      if (tooOften !== undefined) return tooOften;
      await this.startTest(actor, mailbox);
    }
    return this.answer(personId);
  }

  /** That every letter is sent by hand, or no longer. Somebody who has a mailbox takes that away instead. */
  async chooseByHand(actor: Actor, personId: PersonId, byHand: boolean): Promise<MailboxResult> {
    const not = await this.whyNot(actor, personId);
    if (not !== undefined) return not;
    if (
      (await this.only(personId)) === undefined &&
      (await this.parts.repository.rememberByHand(personId, byHand))
    ) {
      await this.note(actor, personId, {
        action: 'sending-by-hand-switched',
        details: { on: byHand },
      });
    }
    return this.answer(personId);
  }

  /**
   * Takes the mailbox and its password away. From then on every letter is sent by hand, and whoever does it is
   * told so. Harmless when there is none.
   */
  async remove(actor: Actor, personId: PersonId): Promise<{ readonly ok: true } | MailboxRefusal> {
    const not = await this.whyNot(actor, personId);
    if (not !== undefined) return not;
    const mailboxes = await this.parts.store.listMailConnections(personId);
    // First, because it counts only once the mailbox is gone: the app can stop anywhere in between.
    if (mailboxes.length > 0) await this.parts.repository.rememberByHand(personId, true);
    for (const { id } of mailboxes) await this.parts.store.removeMailConnection(personId, id);
    if (mailboxes.length > 0) await this.note(actor, personId, REMOVED);
    return { ok: true };
  }

  /** The wait is a part of it, so that the next one of the same account does not tell how long this took. */
  private async look({ sending, reading }: MailSettings): Promise<MailServerAnswer> {
    const { mailServers, timers } = this.parts;
    const from = timers.now();
    const answer = await mailServers.check([
      { host: sending.host, port: sending.port, use: 'sending' },
      { host: reading.host, port: reading.port, use: 'reading' },
    ]);
    if (!answer.usable) {
      const took = timers.now() - from;
      const steps = Math.max(1, Math.ceil(took / REFUSAL_STEP_MS));
      await new Promise<void>((resolve) => {
        timers.after(steps * REFUSAL_STEP_MS - took, resolve);
      });
    }
    return answer;
  }

  private async whyNot(actor: Actor, personId: PersonId): Promise<MailboxRefusal | undefined> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return refused(decision.reason);
    return decision.via === 'owner' ? undefined : refused('only-the-owner');
  }

  /** All that is wrong at once. It asks nobody. */
  private check({
    settings: typed,
    password,
  }: Parameters<Mailboxes['save']>[2]):
    { readonly ok: true; readonly settings: MailSettings } | MailboxRefusal {
    const settings = checkMailSettings(typed);
    const secret = checkMailPassword(password);
    const ports = settings.ok ? this.ownPortsIn(settings.settings) : [];
    if (settings.ok && secret.ok && ports.length === 0) return settings;
    const problems: FieldProblem[] = [
      ...(settings.ok ? ports : settings.problems.map(inSettings)),
      ...(secret.ok ? [] : secret.problems),
    ];
    return {
      ok: false,
      reason: 'invalid',
      problems,
      ...(ports.length === 0 ? {} : { problemCode: 'MAILBOX-01' }),
    };
  }

  private ownPortsIn(settings: MailSettings): readonly FieldProblem[] {
    return (['sending', 'reading'] as const).flatMap((use) => {
      const field = `${use}.port` as const;
      return this.parts.ownPorts.includes(settings[use].port)
        ? [inSettings({ field, message: `${FIELD_NAMES[field]}: ${OWN_PORT}` })]
        : [];
    });
  }

  private takeTry({ accountId }: Actor, personId: PersonId): MailboxRefusal | undefined {
    const seconds = this.tries.take(accountId, personId);
    return seconds === undefined ? undefined : { ok: false, reason: 'too-often', seconds };
  }

  /** It never fails, because the mailbox is saved by then. The person can press "Test" again. */
  private async startTest(actor: Actor, { id, personId }: MailConnection): Promise<void> {
    const { logger, queue } = this.parts;
    this.starting.add(personId);
    try {
      const { queued, reason } = await queue.add(actor, personId, 'test_mailbox', { mailbox: id });
      if (queued) return;
      logger.info('A mailbox was not tested, because the job for it was refused', {
        personId,
        reason,
      });
    } catch (error) {
      logger.error('The test of a mailbox could not be started. It is stored as it is', {
        ...describeError(error),
        personId,
      });
    } finally {
      this.starting.delete(personId);
    }
  }

  private async only(personId: PersonId): Promise<MailConnection | undefined> {
    return (await this.parts.store.listMailConnections(personId))[0];
  }

  private async isTesting(personId: PersonId): Promise<boolean> {
    return (
      this.starting.has(personId) ||
      (await this.parts.openJobs.hasOpenJobs(personId, 'test_mailbox'))
    );
  }

  private async answer(personId: PersonId): Promise<MailboxResult> {
    // In this order: a test that ends in between is then shown as running once more, and not as missing.
    const isTesting = await this.isTesting(personId);
    const mailbox = await this.only(personId);
    const byHand = mailbox === undefined && (await this.choseByHand(personId));
    return {
      ok: true,
      mailbox: { ...shown(mailbox, isTesting), ...(byHand ? { sendsByHand: true } : {}) },
    };
  }

  /** What cannot be read is no choice. */
  private async choseByHand(personId: PersonId): Promise<boolean> {
    try {
      return (await this.parts.repository.find(personId))?.sendsByHand === true;
    } catch (error) {
      if (!(error instanceof UnreadablePersonError)) throw error;
      return false;
    }
  }

  /** What was saved is saved all the same when this fails. The log then has what the entry would have. */
  private async note({ accountId }: Actor, personId: PersonId, what: Noted): Promise<void> {
    const { audit, ids, logger } = this.parts;
    try {
      const id = asAuditEntryId(ids.newId());
      const entry: NewAuditEntry = { id, personId, accountId, ...what };
      await audit.add(entry);
    } catch (error) {
      logger.error('A change was saved, and the audit trail has no entry about it', {
        ...describeError(error),
        action: what.action,
        accountId,
        personId,
      });
    }
  }
}

type Noted = {
  [Entry in NewAuditEntry as Entry['action']]: Pick<Entry, 'action' | 'details'>;
}['mailbox-connected' | 'mailbox-changed' | 'mailbox-removed' | 'sending-by-hand-switched'];
const CONNECTED = { action: 'mailbox-connected', details: {} } as const;
const CHANGED = { action: 'mailbox-changed', details: {} } as const;
const REMOVED = { action: 'mailbox-removed', details: {} } as const;

/** Chosen field by field. What is stored can be damaged, and never comes out as it is. */
function shown(mailbox: MailConnection | undefined, isTesting: boolean): MailboxAnswer {
  if (mailbox === undefined) {
    return { state: 'none', settings: undefined, test: { state: 'never' } };
  }
  const settings = settingsOf(mailbox);
  const isUsable = settings !== undefined && !needsPassword(mailbox);
  return {
    state: isUsable ? 'saved' : 'reconnect',
    settings,
    test: isTesting ? { state: 'running' } : lastTest(mailbox, settings),
  };
}

function lastTest(
  { lastTest: stored }: MailConnection,
  settings: MailSettings | undefined,
): MailboxTest {
  const result = readMailTest(stored);
  if (stored === undefined || result.state === 'never') return { state: 'never' };
  const at = stored.at.toISOString();
  if (result.state === 'passed') return { state: 'passed', at };
  const { about, problem, mailboxesNotFound = [] } = result;
  const names = mailboxesNotFound.flatMap((index) => settings?.mailboxes?.[index] ?? []);
  return {
    state: 'failed',
    at,
    about,
    problem,
    problemCode: mailProblemCode(problem),
    ...(names.length === 0 ? {} : { mailboxesNotFound: names }),
  };
}

/** The page sends the settings in a field of that name. */
const inSettings = ({ field, message }: FieldProblem): FieldProblem => ({
  field: field === 'settings' ? field : `settings.${field}`,
  message,
});

type Plain = Extract<MailboxRefusal, { readonly reason: WhoMayNot | 'unreadable' | 'no-mailbox' }>;
const refused = (reason: Plain['reason']): Plain => ({ ok: false, reason });
const gone = (): Plain => refused('no_such_person');
