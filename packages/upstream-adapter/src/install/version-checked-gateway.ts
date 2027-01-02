import {
  UpstreamError,
  type AddReplyResult,
  type FormProblem,
  type JobHold,
  type MailboxLogin,
  type PastedReply,
  type PersonId,
  type PersonProfile,
  type PrepareResult,
  type ReadRepliesResult,
  type RequestRef,
  type SendOptions,
  type SendResult,
  type ShownLetter,
  type StopSignal,
  type UpstreamGateway,
  type UpstreamRecord,
  type WaitingForm,
  type WrittenReminders,
} from '@unlisted/core';
import { SUPPORTED_UPSTREAM_VERSIONS, isSupportedUpstreamVersion } from '../supported-versions.js';
import type { InstalledVersionReader } from './installed-version.js';

/** The message has the version as the name of an installed folder gives it, and no path. */
export class UnsupportedUpstreamVersionError extends UpstreamError {
  constructor(readonly installedVersion: string | undefined) {
    super(
      'not-finished',
      `No job was started: ${
        installedVersion === undefined
          ? 'upstream is not installed'
          : `upstream ${installedVersion} is installed, which this version of Unlisted does not support`
      } (supported: ${SUPPORTED_UPSTREAM_VERSIONS.join(', ')})`,
      'JOB-05',
    );
    this.name = 'UnsupportedUpstreamVersionError';
  }
}

/** Fails with an `UpstreamError` unless the installed upstream is a supported version. */
export async function checkInstalledVersion(installed: InstalledVersionReader): Promise<void> {
  const version = await installed.read();
  if (version === undefined || !isSupportedUpstreamVersion(version)) {
    throw new UnsupportedUpstreamVersionError(version);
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

  async prepare(...given: Parameters<UpstreamGateway['prepare']>): Promise<PrepareResult> {
    const [, , stop] = given;
    await this.requireSupportedVersion(stop);
    return this.inner.prepare(...given);
  }

  async writeReminders(
    ...given: Parameters<UpstreamGateway['writeReminders']>
  ): Promise<WrittenReminders> {
    const [, , stop] = given;
    await this.requireSupportedVersion(stop);
    return this.inner.writeReminders(...given);
  }

  async setAside(personId: PersonId, shown: ShownLetter, stop: StopSignal): Promise<void> {
    await this.requireSupportedVersion(stop);
    return this.inner.setAside(personId, shown, stop);
  }

  async markSent(personId: PersonId, shown: ShownLetter, stop: StopSignal): Promise<void> {
    await this.requireSupportedVersion(stop);
    return this.inner.markSent(personId, shown, stop);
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
    hold: JobHold,
  ): Promise<SendResult> {
    await this.requireSupportedVersion(hold.stop);
    return this.inner.sendQueued(personId, mailbox, what, hold);
  }

  async readReplies(
    personId: PersonId,
    mailbox: MailboxLogin,
    hold: JobHold,
  ): Promise<ReadRepliesResult> {
    await this.requireSupportedVersion(hold.stop);
    return this.inner.readReplies(personId, mailbox, hold);
  }

  readRecord(personId: PersonId): Promise<UpstreamRecord> {
    return this.inner.readRecord(personId);
  }

  /** The inner gateway refuses a job that was told to stop, so its version does not matter. */
  private async requireSupportedVersion(stop: StopSignal): Promise<void> {
    if (stop.aborted) return;
    await checkInstalledVersion(this.installed);
  }
}
