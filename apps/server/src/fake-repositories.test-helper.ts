import {
  FakeAllowedMailServers,
  FakeChannelRepository,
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
  FakeScheduleRepository,
  FakeWaitingFormRepository,
  SignInSetup,
} from '@unlisted/testing';
import type { OpenRepositories } from './compose.js';

/** An empty database that closes in this way. The accounts and sessions are those of `setup`. */
export function fakeRepositories(
  close: OpenRepositories['close'] = () => Promise.resolve(),
  setup = new SignInSetup(),
): OpenRepositories & {
  readonly people: FakePersonRepository;
  readonly pastedAnswers: FakePastedAnswerRepository;
} {
  const { accountRepository, serviceAccountRepository, sessionRepository } = setup;
  const { linkRepository, audit } = setup;
  const people = new FakePersonRepository();
  const [jobs, requests] = [new FakeJobRepository(), new FakeRequestRepository()];
  const channels = new FakeChannelRepository();
  const pastedAnswers = new FakePastedAnswerRepository(jobs);
  return {
    accessRepository: people,
    accountRepository,
    serviceAccountRepository,
    sessionRepository,
    linkRepository,
    auditRepository: audit,
    people,
    knownPeople: people,
    folderDetails: new FakeFolderDetails(),
    jobRepository: jobs,
    openJobs: jobs,
    credentialRepository: new FakeCredentialRepository(channels),
    allowedMailServers: new FakeAllowedMailServers(),
    requests,
    replies: new FakeReplyRepository(),
    looks: new FakeMailboxLookRepository(),
    sendings: new FakeSendingRepository({ people, jobs, requests, audit, pastedAnswers }),
    events: new FakeEventRepository(people, []),
    channels,
    pastedAnswers,
    waitingForms: new FakeWaitingFormRepository(),
    schedule: new FakeScheduleRepository({ people, jobs }),
    close,
  };
}
