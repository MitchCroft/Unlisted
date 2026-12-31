import {
  FakeEventRepository,
  FakeFolderDetails,
  FakeJobRepository,
  FakeOpenJobs,
  FakePersonRepository,
  FakeReplyRepository,
  FakeRequestRepository,
} from '@unlisted/testing';
import type { OpenRepositories } from './compose.js';

/** An empty database that closes in this way. */
export function fakeRepositories(
  close: OpenRepositories['close'] = () => Promise.resolve(),
): OpenRepositories {
  const people = new FakePersonRepository();
  return {
    accessRepository: people,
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
