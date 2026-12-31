import {
  FakeEventRepository,
  FakeFolderDetails,
  FakeJobRepository,
  FakeOpenJobs,
  FakePersonRepository,
  FakeReplyRepository,
  FakeRequestRepository,
  SignInSetup,
} from '@unlisted/testing';
import type { OpenRepositories } from './compose.js';

/** An empty database that closes in this way. The accounts and sessions are those of `setup`. */
export function fakeRepositories(
  close: OpenRepositories['close'] = () => Promise.resolve(),
  { accountRepository, sessionRepository, audit } = new SignInSetup(),
): OpenRepositories {
  const people = new FakePersonRepository();
  return {
    accessRepository: people,
    accountRepository,
    sessionRepository,
    auditRepository: audit,
    people,
    knownPeople: people,
    folderDetails: new FakeFolderDetails(),
    jobRepository: new FakeJobRepository(),
    openJobs: new FakeOpenJobs(),
    requests: new FakeRequestRepository(),
    replies: new FakeReplyRepository(),
    events: new FakeEventRepository(people, []),
    close,
  };
}
