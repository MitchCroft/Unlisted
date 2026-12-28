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

/** Records calls and returns scripted results. Contract tests check it against the real gateway. */
export class FakeUpstreamGateway implements UpstreamGateway {
  readonly calls: { method: string; personId: PersonId }[] = [];
  requests: readonly UpstreamRequest[] = [];

  setProfile(personId: PersonId, _profile: PersonProfile): Promise<void> {
    this.calls.push({ method: 'setProfile', personId });
    return Promise.resolve();
  }
  prepare(personId: PersonId): Promise<PrepareResult> {
    this.calls.push({ method: 'prepare', personId });
    return Promise.resolve({ written: 0 });
  }
  sendQueued(personId: PersonId, options: SendOptions): Promise<SendResult> {
    this.calls.push({ method: 'sendQueued', personId });
    // Upstream holds first letters until the first-letter warning is answered.
    return Promise.resolve({
      sent: 0,
      heldForConsent: options.acceptFirstLetterWarning ? 0 : 1,
      refused: 0,
    });
  }
  readReplies(personId: PersonId): Promise<ReadRepliesResult> {
    this.calls.push({ method: 'readReplies', personId });
    return Promise.resolve({ matched: 0 });
  }
  listRequests(personId: PersonId): Promise<readonly UpstreamRequest[]> {
    this.calls.push({ method: 'listRequests', personId });
    return Promise.resolve(this.requests);
  }
}
