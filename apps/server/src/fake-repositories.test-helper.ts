import {
  FakeAuditRepository,
  FakeClock,
  FakeEventRepository,
  FakeFolderDetails,
  FakeJobRepository,
  FakeOpenJobs,
  FakePersonRepository,
  FakeReplyRepository,
  FakeRequestRepository,
  FakeSendingRepository,
} from '@unlisted/testing';
import type { OpenRepositories } from './compose.js';

/** An empty database that closes in this way. */
export function fakeRepositories(
  close: OpenRepositories['close'] = () => Promise.resolve(),
): OpenRepositories {
  const people = new FakePersonRepository();
  const [jobs, requests] = [new FakeJobRepository(), new FakeRequestRepository()];
  const audit = new FakeAuditRepository(new FakeClock());
  return {
    accessRepository: people,
    people,
    knownPeople: people,
    folderDetails: new FakeFolderDetails(),
    jobRepository: jobs,
    openJobs: new FakeOpenJobs(),
    requests,
    replies: new FakeReplyRepository(),
    sendings: new FakeSendingRepository({ people, jobs, requests, audit }),
    events: new FakeEventRepository(people, []),
    close,
  };
}
