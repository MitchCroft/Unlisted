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
import type { InstalledVersionReader } from './installed-version.js';

export class UnsupportedUpstreamVersionError extends Error {}

export class VersionCheckedGateway implements UpstreamGateway {
  constructor(
    private readonly inner: UpstreamGateway,
    private readonly installed: InstalledVersionReader,
  ) {}

  setProfile(personId: PersonId, profile: PersonProfile): Promise<void> {
    void this.installed;
    return this.inner.setProfile(personId, profile);
  }
  prepare(personId: PersonId): Promise<PrepareResult> {
    return this.inner.prepare(personId);
  }
  sendQueued(personId: PersonId, options: SendOptions): Promise<SendResult> {
    return this.inner.sendQueued(personId, options);
  }
  readReplies(personId: PersonId): Promise<ReadRepliesResult> {
    return this.inner.readReplies(personId);
  }
  listRequests(personId: PersonId): Promise<readonly UpstreamRequest[]> {
    return this.inner.listRequests(personId);
  }
}
