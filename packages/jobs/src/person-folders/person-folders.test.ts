import { FakePersonFolders } from '@unlisted/testing';
import { describePersonFoldersContract } from './person-folders-contract.js';
import { createDiskHarness } from './test-support.js';

describePersonFoldersContract('fake', (people) => {
  const folders = new FakePersonFolders(people);
  return Promise.resolve({
    folders,
    unmount: () => {
      folders.mounted = false;
      return Promise.resolve();
    },
    mount: () => {
      folders.mounted = true;
      return Promise.resolve();
    },
    lose: (personId) => {
      folders.lose(personId);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  });
});

describePersonFoldersContract('disk', createDiskHarness);
