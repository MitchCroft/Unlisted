import type {
  PersonId,
  PersonProfile,
  PrepareResult,
  ReadRepliesResult,
  SendOptions,
  SendResult,
  UpstreamGateway,
  UpstreamRequest,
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
 * installed package can change while the app runs. Listing requests reads a file and starts no job,
 * so people can still see their requests when the version is wrong.
 */
export class VersionCheckedGateway implements UpstreamGateway {
  constructor(
    private readonly inner: UpstreamGateway,
    private readonly installed: InstalledVersionReader,
  ) {}

  async setProfile(personId: PersonId, profile: PersonProfile): Promise<void> {
    await this.requireSupportedVersion();
    await this.inner.setProfile(personId, profile);
  }

  async prepare(personId: PersonId): Promise<PrepareResult> {
    await this.requireSupportedVersion();
    return this.inner.prepare(personId);
  }

  async sendQueued(personId: PersonId, options: SendOptions): Promise<SendResult> {
    await this.requireSupportedVersion();
    return this.inner.sendQueued(personId, options);
  }

  async readReplies(personId: PersonId): Promise<ReadRepliesResult> {
    await this.requireSupportedVersion();
    return this.inner.readReplies(personId);
  }

  listRequests(personId: PersonId): Promise<readonly UpstreamRequest[]> {
    return this.inner.listRequests(personId);
  }

  private async requireSupportedVersion(): Promise<void> {
    const version = await this.installed.read();
    if (version === undefined || !isSupportedUpstreamVersion(version)) {
      throw new UnsupportedUpstreamVersionError(version);
    }
  }
}
