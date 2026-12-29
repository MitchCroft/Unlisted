import type {
  AddReplyResult,
  FormProblem,
  MailboxLogin,
  PastedReply,
  PersonId,
  PersonProfile,
  PrepareOptions,
  PrepareResult,
  ReadRepliesResult,
  RequestRef,
  SendOptions,
  SendResult,
  ShownLetter,
  StopSignal,
  UpstreamGateway,
  UpstreamRecord,
  WaitingForm,
} from '@unlisted/core';
import { addReply, listForms, markSent, reportForm, setAside } from './gateway/decisions.js';
import { OpenedFolder, PersonJob, type GatewayParts } from './gateway/job.js';
import { prepare } from './gateway/prepare.js';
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
  constructor(private readonly parts: GatewayParts) {}

  async setProfile(personId: PersonId, profile: PersonProfile, stop: StopSignal): Promise<void> {
    return setProfile(await this.jobFor(personId, stop), profile);
  }
  async prepare(
    personId: PersonId,
    what: PrepareOptions,
    stop: StopSignal,
  ): Promise<PrepareResult> {
    return prepare(await this.jobFor(personId, stop), what);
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
    stop: StopSignal,
  ): Promise<SendResult> {
    return sendQueued(await this.jobFor(personId, stop), mailbox, what);
  }
  async readReplies(
    personId: PersonId,
    mailbox: MailboxLogin,
    stop: StopSignal,
  ): Promise<ReadRepliesResult> {
    return readReplies(await this.jobFor(personId, stop), mailbox);
  }
  async readRecord(personId: PersonId): Promise<UpstreamRecord> {
    return readRecord(await OpenedFolder.open(personId, this.parts.folders));
  }

  private jobFor(personId: PersonId, stop: StopSignal): Promise<PersonJob> {
    return PersonJob.start(personId, this.parts, stop);
  }
}
