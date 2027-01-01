import {
  FakeCredentialRepository,
  FakeEventRepository,
  FakeFolderDetails,
  FakeJobRepository,
  FakePastedAnswerRepository,
  FakePersonRepository,
  FakeMailboxLookRepository,
  FakeReplyRepository,
  FakeRequestRepository,
  FakeSendingRepository,
  FakeWaitingFormRepository,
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
    openJobs: jobs,
    credentialRepository: new FakeCredentialRepository(),
    requests,
    replies: new FakeReplyRepository(),
    looks: new FakeMailboxLookRepository(),
    sendings: new FakeSendingRepository({ people, jobs, requests, audit }),
    events: new FakeEventRepository(people, []),
    pastedAnswers: new FakePastedAnswerRepository(jobs),
    waitingForms: new FakeWaitingFormRepository(),
    close,
  };
}
