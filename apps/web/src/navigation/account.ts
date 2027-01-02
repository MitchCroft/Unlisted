import { createContext, useContext } from 'react';
import type { PeopleAnswer, WhoIsSignedIn } from '@unlisted/core';
import type { Unread } from '../notifications/unread.js';
import { ownPerson } from './people.js';

/** Who is signed in, and everybody whose requests they can see. */
export interface Account extends PeopleAnswer, Unread {
  readonly who: WhoIsSignedIn;
  /** Asks for the people again, after something about one of them has changed. */
  readonly peopleChanged: () => void;
}

export const AccountContext = createContext<Account | undefined>(undefined);

export function useAccount(): Account {
  const account = useContext(AccountContext);
  if (account === undefined) throw new Error('This has to be inside SignedIn');
  return account;
}

/** Whether what a page says about this person can say "you": they are who is signed in and reads it. */
export function useIsOwn(personId: string): boolean {
  const { people } = useAccount();
  return ownPerson(people)?.id === personId;
}

/**
 * What a page asks the server about a person. Undefined for somebody whom this account cannot see, so that
 * nothing is asked about them: `PersonFrame` says then that there is no such page.
 */
export function useAskAbout(
  personId: string,
): { readonly params: { readonly personId: string } } | undefined {
  const { people } = useAccount();
  return people.some(({ id }) => id === personId) ? { params: { personId } } : undefined;
}
