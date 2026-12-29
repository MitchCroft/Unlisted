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
import { SUPPORTED_UPSTREAM_VERSIONS, isSupportedUpstreamVersion } from '../supported-versions.js';
import type { InstalledVersionReader } from './installed-version.js';

export class UnsupportedUpstreamVersionError extends Error {
  constructor(readonly installedVersion: string | undefined) {
    super(
      `No job was started: ${
        installedVersion === undefined
          ? 'upstream is not installed'
          : `upstream ${installedVersion} is installed, which this version of Unlisted does not support`
      } (supported: ${SUPPORTED_UPSTREAM_VERSIONS.join(', ')})`,
    );
    this.name = 'UnsupportedUpstreamVersionError';
  }
}

/**
 * Wraps the real gateway and refuses to start a job unless the installed upstream is a supported
 * version (docs/design.md, Integration rules, rule 3). It checks before every job, because the
 * installed package can change while the app runs. `readRecord` reads a file and starts no job, so
 * people can still see their requests when the version is wrong.
 */
export class VersionCheckedGateway implements UpstreamGateway {
  constructor(
    private readonly inner: UpstreamGateway,
    private readonly installed: InstalledVersionReader,
  ) {}

  async setProfile(personId: PersonId, profile: PersonProfile): Promise<void> {
    await this.requireSupportedVersion();
    return this.inner.setProfile(personId, profile);
  }

  async prepare(personId: PersonId, options: PrepareOptions): Promise<PrepareResult> {
    await this.requireSupportedVersion();
    return this.inner.prepare(personId, options);
  }

  async setAside(personId: PersonId, letter: LetterId): Promise<void> {
    await this.requireSupportedVersion();
    return this.inner.setAside(personId, letter);
  }

  async markSent(personId: PersonId, letter: LetterId): Promise<void> {
    await this.requireSupportedVersion();
    return this.inner.markSent(personId, letter);
  }

  async listForms(personId: PersonId): Promise<readonly WaitingForm[]> {
    await this.requireSupportedVersion();
    return this.inner.listForms(personId);
  }

  async reportForm(personId: PersonId, ref: RequestRef, problem: FormProblem): Promise<void> {
    await this.requireSupportedVersion();
    return this.inner.reportForm(personId, ref, problem);
  }

  async addReply(personId: PersonId, reply: PastedReply): Promise<AddReplyResult> {
    await this.requireSupportedVersion();
    return this.inner.addReply(personId, reply);
  }

  async sendQueued(
    personId: PersonId,
    mailbox: MailboxLogin,
    options: SendOptions,
  ): Promise<SendResult> {
    await this.requireSupportedVersion();
    return this.inner.sendQueued(personId, mailbox, options);
  }

  async readReplies(personId: PersonId, mailbox: MailboxLogin): Promise<ReadRepliesResult> {
    await this.requireSupportedVersion();
    return this.inner.readReplies(personId, mailbox);
  }

  readRecord(personId: PersonId): Promise<UpstreamRecord> {
    return this.inner.readRecord(personId);
  }

  private async requireSupportedVersion(): Promise<void> {
    const version = await this.installed.read();
    if (version === undefined || !isSupportedUpstreamVersion(version)) {
      throw new UnsupportedUpstreamVersionError(version);
    }
  }
}
