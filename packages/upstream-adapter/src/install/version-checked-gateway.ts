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
  StopSignal,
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

  async setProfile(personId: PersonId, profile: PersonProfile, stop: StopSignal): Promise<void> {
    await this.requireSupportedVersion(stop);
    return this.inner.setProfile(personId, profile, stop);
  }

  async prepare(
    personId: PersonId,
    what: PrepareOptions,
    stop: StopSignal,
  ): Promise<PrepareResult> {
    await this.requireSupportedVersion(stop);
    return this.inner.prepare(personId, what, stop);
  }

  async setAside(personId: PersonId, letter: LetterId, stop: StopSignal): Promise<void> {
    await this.requireSupportedVersion(stop);
    return this.inner.setAside(personId, letter, stop);
  }

  async markSent(personId: PersonId, letter: LetterId, stop: StopSignal): Promise<void> {
    await this.requireSupportedVersion(stop);
    return this.inner.markSent(personId, letter, stop);
  }

  async listForms(personId: PersonId, stop: StopSignal): Promise<readonly WaitingForm[]> {
    await this.requireSupportedVersion(stop);
    return this.inner.listForms(personId, stop);
  }

  async reportForm(
    personId: PersonId,
    ref: RequestRef,
    problem: FormProblem,
    stop: StopSignal,
  ): Promise<void> {
    await this.requireSupportedVersion(stop);
    return this.inner.reportForm(personId, ref, problem, stop);
  }

  async addReply(
    personId: PersonId,
    reply: PastedReply,
    stop: StopSignal,
  ): Promise<AddReplyResult> {
    await this.requireSupportedVersion(stop);
    return this.inner.addReply(personId, reply, stop);
  }

  async sendQueued(
    personId: PersonId,
    mailbox: MailboxLogin,
    what: SendOptions,
    stop: StopSignal,
  ): Promise<SendResult> {
    await this.requireSupportedVersion(stop);
    return this.inner.sendQueued(personId, mailbox, what, stop);
  }

  async readReplies(
    personId: PersonId,
    mailbox: MailboxLogin,
    stop: StopSignal,
  ): Promise<ReadRepliesResult> {
    await this.requireSupportedVersion(stop);
    return this.inner.readReplies(personId, mailbox, stop);
  }

  readRecord(personId: PersonId): Promise<UpstreamRecord> {
    return this.inner.readRecord(personId);
  }

  /** A job that was told to stop starts no process, not even for the version. The inner one refuses it. */
  private async requireSupportedVersion(stop: StopSignal): Promise<void> {
    if (stop.aborted) return;
    const version = await this.installed.read();
    if (version === undefined || !isSupportedUpstreamVersion(version)) {
      throw new UnsupportedUpstreamVersionError(version);
    }
  }
}
