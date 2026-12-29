import type {
  KeptLetter,
  KnownRequest,
  PersonId,
  RequestChanges,
  RequestList,
  RequestRef,
  RequestRepository,
  RequestWithLetters,
  StoredRequests,
  WaitingLetter,
} from '@unlisted/core';

type Damaged = 'request' | 'waiting' | 'sent';

/** Not written yet. */
export class FakeRequestRepository implements RequestRepository {
  constructor(_people?: Iterable<PersonId>) {}
  list(_personId: PersonId): Promise<RequestList> {
    return notYet();
  }
  find(_personId: PersonId, _ref: RequestRef): Promise<RequestWithLetters | undefined> {
    return notYet();
  }
  listWaiting(_personId: PersonId): Promise<readonly WaitingLetter[]> {
    return notYet();
  }
  load(_personId: PersonId): Promise<StoredRequests> {
    return notYet();
  }
  save(_personId: PersonId, _basedOn: string, _changes: RequestChanges): Promise<boolean> {
    return notYet();
  }
  addSent(_personId: PersonId, _letters: readonly KeptLetter[]): Promise<boolean> {
    return notYet();
  }
  deletePerson(_personId: PersonId): void {}
  damage(_personId: PersonId, _what: Damaged, _ref: RequestRef): void {}
}
const notYet = (): Promise<never> => Promise.reject(new Error('Not written yet'));
export type { KnownRequest };
