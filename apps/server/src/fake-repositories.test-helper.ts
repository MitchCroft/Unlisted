import {
  FakeCredentialRepository,
  FakeEventRepository,
  FakeFolderDetails,
  FakeJobRepository,
  FakeOpenJobs,
  FakePersonRepository,
  FakeReplyRepository,
  FakeRequestRepository,
  FakeSendingRepository,
  SignInSetup,
} from '@unlisted/testing';
import type { OpenRepositories } from './compose.js';

/** An empty database that closes in this way. The accounts and sessions are those of `setup`. */
export function fakeRepositories(
  close: OpenRepositories['close'] = () => Promise.resolve(),
  { accountRepository, sessionRepository, audit } = new SignInSetup(),
): OpenRepositories {
  const people = new FakePersonRepository();
  const [jobs, requests] = [new FakeJobRepository(), new FakeRequestRepository()];
  return {
    accessRepository: people,
    accountRepository,
    sessionRepository,
    auditRepository: audit,
    people,
    knownPeople: people,
    folderDetails: new FakeFolderDetails(),
    jobRepository: jobs,
    openJobs: new FakeOpenJobs(),
    requests,
    replies: new FakeReplyRepository(),
    sendings: new FakeSendingRepository({ people, jobs, requests, audit }),
    events: new FakeEventRepository(people, []),
    credentials: new FakeCredentialRepository(),
    close,
  };
}
