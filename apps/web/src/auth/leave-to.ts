import { createContext, useContext } from 'react';

/** Sends the browser to an address outside of the app. The page goes, with everything on it. */
export type LeaveTo = (address: string) => void;

export const LeaveToContext = createContext<LeaveTo | undefined>(undefined);

export function useLeaveTo(): LeaveTo {
  const leaveTo = useContext(LeaveToContext);
  if (leaveTo === undefined) throw new Error('This has to be inside SignedIn');
  return leaveTo;
}
