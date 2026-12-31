import { createContext, useContext } from 'react';
import type { PeopleAnswer, WhoIsSignedIn } from '@unlisted/core';

/** Who is signed in, and everybody whose requests they can see. */
export interface Account extends PeopleAnswer {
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
