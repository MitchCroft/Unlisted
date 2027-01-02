import { isAbsolute } from 'node:path';
import type {
  AddReplyResult,
  FormProblem,
  JobHold,
  MailboxLogin,
  PastedReply,
  PersonId,
  PersonProfile,
  LettersWritten,
  PrepareOptions,
  PrepareResult,
  ReadRepliesResult,
  RemindersToWrite,
  RequestRef,
  SendOptions,
  SendResult,
  ShownLetter,
  StopSignal,
  UpstreamGateway,
  UpstreamRecord,
  WaitingForm,
  WrittenReminders,
} from '@unlisted/core';
import { addReply, listForms, markSent, reportForm, setAside } from './gateway/decisions.js';
import { OpenedFolder, PersonJob, type GatewayParts } from './gateway/job.js';
import { prepare, writeReminders } from './gateway/prepare.js';
import { readRecord } from './gateway/read-record.js';
import { readReplies } from './gateway/read-replies.js';
import { sendQueued } from './gateway/send.js';
import { setProfile } from './gateway/set-profile.js';

/**
 * The real gateway: runs upstream's MCP server as a short-lived subprocess per job. Each method is in
 * a file of its own in `gateway/`, and gets the person's folder from here. Behaviour to implement is
 * recorded in docs/research/upstream-findings.md.
 *
 * It does not check the version of upstream (`VersionCheckedGateway` does) and does not hold the
 * person's lock (its caller does).
 */
export class SubprocessUpstreamGateway implements UpstreamGateway {
  constructor(private readonly parts: GatewayParts) {
    // Jobs run in a person's folder, so any other path would be looked for there.
    if (!isAbsolute(parts.mailCertificates)) {
      throw new Error('The path of the certificates for mail servers must be an absolute path');
    }
  }

  async setProfile(personId: PersonId, profile: PersonProfile, stop: StopSignal): Promise<void> {
    return setProfile(await this.jobFor(personId, stop), profile);
  }
  async prepare(
    personId: PersonId,
    what: PrepareOptions,
    stop: StopSignal,
    onWritten?: LettersWritten,
  ): Promise<PrepareResult> {
    return prepare(await this.jobFor(personId, stop), what, onWritten);
  }
  async writeReminders(
    personId: PersonId,
    what: RemindersToWrite,
    stop: StopSignal,
  ): Promise<WrittenReminders> {
    return writeReminders(await this.jobFor(personId, stop), what);
  }
  async setAside(personId: PersonId, shown: ShownLetter, stop: StopSignal): Promise<void> {
    return setAside(await this.jobFor(personId, stop), shown);
  }
  async markSent(personId: PersonId, shown: ShownLetter, stop: StopSignal): Promise<void> {
    return markSent(await this.jobFor(personId, stop), shown);
  }
  async listForms(personId: PersonId, stop: StopSignal): Promise<readonly WaitingForm[]> {
    return listForms(await this.jobFor(personId, stop));
  }
  async reportForm(
    personId: PersonId,
    ref: RequestRef,
    problem: FormProblem,
    stop: StopSignal,
  ): Promise<void> {
    return reportForm(await this.jobFor(personId, stop), ref, problem);
  }
  async addReply(
    personId: PersonId,
    reply: PastedReply,
    stop: StopSignal,
  ): Promise<AddReplyResult> {
    return addReply(await this.jobFor(personId, stop), reply);
  }
  async sendQueued(
    personId: PersonId,
    mailbox: MailboxLogin,
    what: SendOptions,
    hold: JobHold,
  ): Promise<SendResult> {
    return sendQueued(await this.jobFor(personId, hold.stop), mailbox, what, hold);
  }
  async readReplies(
    personId: PersonId,
    mailbox: MailboxLogin,
    hold: JobHold,
  ): Promise<ReadRepliesResult> {
    return readReplies(await this.jobFor(personId, hold.stop), mailbox, hold);
  }
  async readRecord(personId: PersonId): Promise<UpstreamRecord> {
    return readRecord(await OpenedFolder.open(personId, this.parts.folders));
  }

  private jobFor(personId: PersonId, stop: StopSignal): Promise<PersonJob> {
    return PersonJob.start(personId, this.parts, stop);
  }
}
