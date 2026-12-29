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
    writeLetters: (personId, letters) => {
      folders.writeLetters(personId, letters);
      return Promise.resolve();
    },
    readLetters: (personId) => Promise.resolve(folders.readLetters(personId)),
    close: () => Promise.resolve(),
  });
});

describePersonFoldersContract('disk', createDiskHarness);
