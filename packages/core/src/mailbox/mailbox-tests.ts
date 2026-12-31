import type { CredentialReader, OpenedMailConnection } from '../credentials/credential-reader.js';
import type { CredentialStore } from '../credentials/credential-store.js';
import type { PersonId } from '../ids.js';
import type { JobHandler, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job } from '../jobs/job.js';
import { checkMailSettings } from '../mail/mail-settings.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { MailCheck } from '../ports/mail-check.js';
import type { MailboxConnections } from '../ports/mailbox-connections.js';
import type { PersonRepository } from '../ports/person-repository.js';
import type { ReplyTextReader } from '../ports/reply-text-reader.js';
import type { MailboxLogin, MailProblem } from '../ports/upstream.js';
import { mailProblemCode } from '../problems/mail-problems.js';
import {
  MOST_REFUSED,
  readMailTest,
  storeMailTest,
  type MailTestResult,
} from './mail-test-result.js';

export interface MailboxTestsParts {
  readonly people: Pick<PersonRepository, 'find'>;
  readonly credentials: Pick<CredentialReader, 'openMailConnection'>;
  readonly store: Pick<CredentialStore, 'listMailConnections' | 'recordMailTest'>;
  readonly mailCheck: MailCheck;
  /** Only signs in, so a test finds no reply that somebody would then miss. */
  readonly reader: Pick<ReplyTextReader, 'signIn'>;
  readonly clock: Clock;
  readonly logger: Logger;
}

const DONE: JobResult = { outcome: 'done' };
/** The log has the reason: from here, or from the runner when the job was told to stop. */
const FAILED: JobResult = { outcome: 'failed' };

/** Why a mailbox does not work. */
interface Trouble {
  readonly about: 'sending' | 'reading';
  readonly problem: MailProblem;
  /** In the app's words, never in those of the mail server. */
  readonly reason: string;
  readonly code?: number | string;
  /** Of `MailboxLogin.settings.mailboxes`. */
  readonly foldersNotFound?: readonly string[];
}

/**
 * The job `test_mailbox`: signs in to send, signs in to read, and leaves. It sends nothing, looks at no mail
 * and does not touch the folder of the person, so what upstream has read stays as it is.
 *
 * A mailbox that does not work is a result and no failure of the job: the person looks at it on the page,
 * and nobody gets a message about it.
 */
export class MailboxTests implements JobHandler, MailboxConnections {
  constructor(private readonly parts: MailboxTestsParts) {}

  async run({ id: jobId, personId, arguments: about }: Job, hold: JobHold): Promise<JobResult> {
    const { credentials, logger, people } = this.parts;
    if (about.mailbox === undefined) {
      logger.warn('A mailbox cannot be tested: the job does not say which', { jobId });
      return FAILED;
    }
    const opened = await credentials.openMailConnection(personId, about.mailbox);
    // It was taken away, or needs a new password first. The page says so.
    if (opened?.credential.state !== 'stored') return DONE;
    const before = readMailTest(opened.lastTest);
    if (before.refused >= MOST_REFUSED) return DONE;
    const checked = checkMailSettings(opened.settings);
    if (!checked.ok) {
      logger.warn('A mailbox cannot be tested: what is stored about it is damaged', { jobId });
      return FAILED;
    }
    const from = (await people.find(personId))?.profile?.email;
    if (from === undefined) {
      logger.warn('A mailbox cannot be tested: the person has no details', { jobId });
      return { outcome: 'failed', failure: 'no-details' };
    }

    const login = { settings: checked.settings, password: opened.credential.secret };
    if (!(await hold.confirm())) return FAILED;
    let trouble = await this.trySending(login, from, hold);
    if (trouble === undefined) {
      if (!(await hold.confirm())) return FAILED;
      trouble = await this.tryReading(login, hold);
    }
    await this.record(jobId, opened, resultOf(before, trouble, login));
    if (trouble !== undefined) this.log(jobId, trouble);
    return DONE;
  }

  /**
   * Only a mailbox that has passed its test is used by a job (`connectedSettings`), so one that is not tested
   * yet was saved since that job, and one that was tested after it began works again.
   */
  async needsNewConnection(personId: PersonId, jobStartedAt: Date | undefined): Promise<void> {
    const { clock, credentials, store } = this.parts;
    for (const { id } of await store.listMailConnections(personId)) {
      const opened = await credentials.openMailConnection(personId, id);
      if (opened?.lastTest === undefined || readMailTest(opened.lastTest).state !== 'passed') {
        continue;
      }
      if (jobStartedAt !== undefined && opened.lastTest.at > jobStartedAt) continue;
      // Which of the two servers refused it is not known here. The password is the same for both.
      const refused: MailTestResult = {
        state: 'failed',
        about: 'reading',
        problem: 'wrong-password',
        refused: MOST_REFUSED,
      };
      // Nothing is recorded when it was saved again since it was opened here.
      await store.recordMailTest(opened, storeMailTest(refused, clock.now()));
    }
  }

  private async trySending(
    login: MailboxLogin,
    from: string,
    { stop }: JobHold,
  ): Promise<Trouble | undefined> {
    // The person's own address: the test tells no company about them, and it takes that back at once.
    const answer = await this.parts.mailCheck.ask(login, { from, to: [from] }, stop);
    if (answer.outcome === 'taken') return undefined;
    // It is asked about the person's own address only, so there is nothing else that it cannot ask about.
    if (answer.outcome === 'not-asked') {
      return { about: 'sending', problem: 'address-not-supported', reason: answer.reason };
    }
    const { problem, reason, code } = answer;
    return { about: 'sending', problem, reason, ...(code === undefined ? {} : { code }) };
  }

  private async tryReading(login: MailboxLogin, { stop }: JobHold): Promise<Trouble | undefined> {
    const { foldersNotFound, stopped } = await this.parts.reader.signIn(login, stop);
    if (stopped !== undefined) return { about: 'reading', ...stopped };
    if (foldersNotFound.length === 0) return undefined;
    const reason = 'some of the mailboxes that are to be read are not there';
    return { about: 'reading', problem: 'mailbox-not-read', reason, foldersNotFound };
  }

  private async record(
    jobId: Job['id'],
    opened: OpenedMailConnection,
    result: MailTestResult,
  ): Promise<void> {
    const { clock, logger, store } = this.parts;
    if (await store.recordMailTest(opened, storeMailTest(result, clock.now()))) return;
    logger.info(
      'A mailbox was changed or taken away while it was tested. That test does not count',
      {
        jobId,
      },
    );
  }

  private log(jobId: Job['id'], { about, code, problem, reason }: Trouble): void {
    // Whoever checked the server has written an entry that says more.
    if (problem === 'server-not-usable') return;
    this.parts.logger.warn('The test of a mailbox found that it does not work', {
      jobId,
      about,
      reason,
      ...(code === undefined ? {} : { code }),
      problemCode: mailProblemCode(problem),
    });
  }
}

function resultOf(
  before: MailTestResult,
  trouble: Trouble | undefined,
  { settings }: MailboxLogin,
): MailTestResult {
  if (trouble === undefined) return { state: 'passed', refused: 0 };
  const { about, foldersNotFound = [], problem } = trouble;
  const mailboxesNotFound = foldersNotFound
    .map((name) => settings.mailboxes?.indexOf(name) ?? -1)
    .filter((index) => index >= 0);
  return {
    state: 'failed',
    refused: before.refused + (problem === 'wrong-password' ? 1 : 0),
    about,
    problem,
    ...(mailboxesNotFound.length === 0 ? {} : { mailboxesNotFound }),
  };
}
