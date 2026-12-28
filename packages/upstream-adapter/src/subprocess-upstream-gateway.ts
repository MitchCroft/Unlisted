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

export class NotImplementedError extends Error {
  constructor(what: string) {
    super(`${what} is not implemented yet (see the task issues)`);
    this.name = 'NotImplementedError';
  }
}

/**
 * The real gateway: runs upstream's MCP server as a short-lived subprocess per job, with the
 * environment from buildJobEnvironment. It is a stub until the Phase 0 and Phase 1 issues land.
 * Behaviour to implement is recorded in docs/research/upstream-findings.md.
 */
export class SubprocessUpstreamGateway implements UpstreamGateway {
  setProfile(_personId: PersonId, _profile: PersonProfile): Promise<void> {
    return Promise.reject(new NotImplementedError('setProfile'));
  }
  prepare(_personId: PersonId): Promise<PrepareResult> {
    return Promise.reject(new NotImplementedError('prepare'));
  }
  sendQueued(_personId: PersonId, _options: SendOptions): Promise<SendResult> {
    return Promise.reject(new NotImplementedError('sendQueued'));
  }
  readReplies(_personId: PersonId): Promise<ReadRepliesResult> {
    return Promise.reject(new NotImplementedError('readReplies'));
  }
  listRequests(_personId: PersonId): Promise<readonly UpstreamRequest[]> {
    return Promise.reject(new NotImplementedError('listRequests'));
  }
}
