import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ROUTES,
  outcomeOfService,
  type ErrorAnswer,
  type ServiceOutcome,
  type WhoIsSignedIn,
} from '@unlisted/core';
import { Server, type Fetch, type Sent } from '../server/send.js';
import type { Failure } from '../ui/index.js';
import { ACCOUNT } from './address.js';
import type { OtherTabs } from './tabs.js';
import { arriveFromService, forgetPlace } from './way-back.js';
import { arriveFromSignOut, type AtTheService } from './way-out.js';

/** Why the page to sign in is there. */
export type WhyOut =
  /** Nobody was signed in when the app was opened. */
  | 'not-yet'
  /** The session was over while the app was open. */
  | 'ended'
  /** Somebody signed out, in this tab or another one. The sign-in service may know them still. */
  | 'left'
  /** The same, and the sign-in service has sent the browser back from signing out there. */
  | 'left-there-too'
  /** Somebody has just signed in, and the browser did not send the session along. */
  | 'not-kept';

export type Who =
  | { readonly state: 'asking' }
  | {
      readonly state: 'failed';
      readonly failure: Failure;
      readonly error: ErrorAnswer | undefined;
    }
  | { readonly state: 'in'; readonly who: WhoIsSignedIn }
  | {
      readonly state: 'out';
      readonly why: WhyOut;
      /** They come from the sign-in service, and it did not work. */
      readonly cameBack?: ServiceOutcome | undefined;
    }
  /** The server knows who it is, and they may not use the app. */
  | { readonly state: 'no-access' };

export interface UseWho {
  readonly server: Server;
  readonly who: Who;
  /** Begins anew, as if the page was loaded again. */
  readonly startAgain: () => void;
  /** After a sign-in that worked. Done when the app knows who it is. */
  readonly signedIn: () => Promise<void>;
  /** After signing out. */
  readonly signedOut: () => void;
  readonly ownSession: OwnSession;
}

/** What the button to sign out calls once the session has ended. */
export const SignedOutContext = createContext<() => void>(() => undefined);
export const useSignedOut = (): (() => void) => useContext(SignedOutContext);

/** What the page about one's own account has to know of this. */
export interface OwnSession {
  /** When the browser has got another session for the same account. */
  readonly renewed: () => Promise<void>;
  /** How connecting it with the service ended, for somebody who has just come back from there. */
  readonly cameBack: () => ServiceOutcome | undefined;
  /** Nobody has to be told that again. */
  readonly seen: () => void;
}
export const OwnSessionContext = createContext<OwnSession | undefined>(undefined);
export function useOwnSession(): OwnSession {
  const session = useContext(OwnSessionContext);
  if (session === undefined) throw new Error('This has to be inside SignedIn');
  return session;
}

/** Who is signed in. Only the server says so: neither the browser nor another tab is believed. */
export function useWho({
  fetch,
  tabs,
}: {
  readonly fetch: Fetch;
  readonly tabs: OtherTabs;
}): UseWho {
  const [who, setWho] = useState<Who>({ state: 'asking' });
  const asking = useRef<AbortController>(undefined);
  // As it was when the page was loaded. The address does not have it for long.
  const [outcome] = useState(() => outcomeOfService(window.location.search));
  const cameBack = useRef(outcome);
  const goBack = useRef<() => void>(undefined);
  const signedOutAt = useRef<AtTheService>(undefined);
  // The server tells of a change through this, and the question itself needs the server.
  const askAgain = useRef<() => void>(() => undefined);
  const [server] = useState(
    () =>
      new Server({
        fetch,
        onWhoChanged: () => {
          askAgain.current();
        },
      }),
  );

  /** Only the newest question counts. */
  const ask = useCallback(
    async (hasJustSignedIn = false): Promise<void> => {
      asking.current?.abort();
      const given = new AbortController();
      asking.current = given;
      const sent = await server.send(ROUTES.whoIsSignedIn, {}, given.signal);
      if (given.signal.aborted) return;
      const ended = cameBack.current;
      const back = goBack.current;
      const leftTo = signedOutAt.current;
      const status = sent.ok ? 200 : sent.error?.statusCode;
      // Without an answer it is still open whether the service has signed somebody in.
      if (status === 200 || status === 401 || status === 403) {
        goBack.current = undefined;
        signedOutAt.current = undefined;
      }
      if (sent.ok) {
        forgetPlace();
        // Before the screens are there, which look at the address.
        back?.();
        // Only the page about the account says it to somebody who is signed in, and not on another day.
        if (window.location.pathname !== ACCOUNT) cameBack.current = undefined;
      }
      setWho((before) => next(before, sent, { hasJustSignedIn, cameBack: ended, leftTo }));
      if (sent.ok && back !== undefined) tabs.tell('signed-in');
    },
    [server, tabs],
  );

  /** At once, without asking: an answer that is on its way must not bring anything back. */
  const leave = useCallback(() => {
    asking.current?.abort();
    server.forget();
    goBack.current = undefined;
    signedOutAt.current = undefined;
    setWho({ state: 'out', why: 'left' });
    // Whoever signs in next does not begin at the page of somebody else.
    window.history.replaceState(null, '', '/');
  }, [server]);

  const startAgain = useCallback(() => {
    setWho({ state: 'asking' });
    void ask();
  }, [ask]);

  useEffect(() => {
    signedOutAt.current = arriveFromSignOut() ?? signedOutAt.current;
    goBack.current = arriveFromService() ?? goBack.current;
    askAgain.current = () => void ask();
    void ask();
    const stopListening = tabs.listen((news) => {
      if (news === 'signed-out') leave();
      else void ask();
    });
    // A page that the browser has kept in its memory comes back as it was, whatever has happened since.
    const comeBack = ({ persisted }: PageTransitionEvent) => {
      if (!persisted) return;
      cameBack.current = undefined;
      // Such as with "back" from the service, when it had an error.
      signedOutAt.current = arriveFromSignOut();
      startAgain();
    };
    window.addEventListener('pageshow', comeBack);
    return () => {
      asking.current?.abort();
      stopListening();
      window.removeEventListener('pageshow', comeBack);
    };
  }, [ask, leave, startAgain, tabs]);

  const signedIn = useCallback(() => {
    tabs.tell('signed-in');
    return ask(true);
  }, [ask, tabs]);
  const signedOut = useCallback(() => {
    tabs.tell('signed-out');
    leave();
  }, [leave, tabs]);

  const [readCameBack, seen] = [
    useCallback(() => cameBack.current, []),
    useCallback(() => {
      cameBack.current = undefined;
    }, []),
  ];
  const ownSession = useMemo(
    () => ({ renewed: signedIn, cameBack: readCameBack, seen }),
    [signedIn, readCameBack, seen],
  );

  return { server, who, startAgain, signedIn, signedOut, ownSession };
}

function next(
  before: Who,
  sent: Sent<WhoIsSignedIn>,
  {
    hasJustSignedIn,
    cameBack,
    leftTo,
  }: {
    readonly hasJustSignedIn: boolean;
    readonly cameBack: ServiceOutcome | undefined;
    readonly leftTo: AtTheService | undefined;
  },
): Who {
  if (sent.ok) return { state: 'in', who: sent.answer };
  const { failure, error } = sent;
  if (error?.statusCode === 401) {
    if (hasJustSignedIn) return { state: 'out', why: 'not-kept' };
    if (before.state === 'out') return before;
    if (before.state === 'in') return { state: 'out', why: 'ended' };
    if (leftTo === undefined) return { state: 'out', why: 'not-yet', cameBack };
    return { state: 'out', why: leftTo === 'answered' ? 'left-there-too' : 'left' };
  }
  if (error?.statusCode === 403) return { state: 'no-access' };
  // Without an answer nobody knows whether anything has changed.
  return before.state === 'in' ? before : { state: 'failed', failure, error };
}
