import type {
  AddReplyResult,
  FormProblem,
  LetterId,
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
  UpstreamGateway,
  UpstreamRecord,
  WaitingForm,
} from '@unlisted/core';
import { addReply, listForms, markSent, reportForm, setAside } from './gateway/decisions.js';
import { PersonJob, type GatewayParts } from './gateway/job.js';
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

  async setProfile(personId: PersonId, profile: PersonProfile): Promise<void> {
    return setProfile(await this.jobFor(personId), profile);
  }
  async prepare(personId: PersonId, options: PrepareOptions): Promise<PrepareResult> {
    return prepare(await this.jobFor(personId), options);
  }
  async setAside(personId: PersonId, letter: LetterId): Promise<void> {
    return setAside(await this.jobFor(personId), letter);
  }
  async markSent(personId: PersonId, letter: LetterId): Promise<void> {
    return markSent(await this.jobFor(personId), letter);
  }
  async listForms(personId: PersonId): Promise<readonly WaitingForm[]> {
    return listForms(await this.jobFor(personId));
  }
  async reportForm(personId: PersonId, ref: RequestRef, problem: FormProblem): Promise<void> {
    return reportForm(await this.jobFor(personId), ref, problem);
  }
  async addReply(personId: PersonId, reply: PastedReply): Promise<AddReplyResult> {
    return addReply(await this.jobFor(personId), reply);
  }
  async sendQueued(
    personId: PersonId,
    mailbox: MailboxLogin,
    options: SendOptions,
  ): Promise<SendResult> {
    return sendQueued(await this.jobFor(personId), mailbox, options);
  }
  async readReplies(personId: PersonId, mailbox: MailboxLogin): Promise<ReadRepliesResult> {
    return readReplies(await this.jobFor(personId), mailbox);
  }
  async readRecord(personId: PersonId): Promise<UpstreamRecord> {
    return readRecord(await this.jobFor(personId));
  }

  private jobFor(personId: PersonId): Promise<PersonJob> {
    return PersonJob.start(personId, this.parts);
  }
}
