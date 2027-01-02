import { useLayoutEffect, type ReactElement, type ReactNode } from 'react';
import { arrive } from '../pages/arrive.js';
import type { Loaded } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { DoorFrame, PageTitle } from '../ui/index.js';
import { texts } from './texts.js';

/** A page before the app. It has no address of its own, so it does by itself what `Pages` does for others. */
export function DoorPage(props: {
  readonly title: string;
  readonly lead?: string | undefined;
  readonly aside?: ReactNode;
  readonly children?: ReactNode;
}): ReactElement {
  const { title, lead, aside, children } = props;
  useLayoutEffect(() => {
    document.title = texts.tabTitle(title);
    arrive({}, false);
  }, [title]);
  return (
    <DoorFrame aside={aside}>
      <PageTitle lead={lead}>{title}</PageTitle>
      {children}
    </DoorFrame>
  );
}

/** The same until it is known what stands there, or when that cannot be found out. */
export function LoadingDoor(props: {
  readonly from: Loaded<unknown>;
  /** Ends the sentence "Loading ...". */
  readonly what: string;
  readonly children?: ReactNode;
}): ReactElement {
  return (
    <DoorFrame>
      {/* Every page has a first heading, which is where somebody with a screen reader starts. */}
      <h1 className="ui-unseen">{texts.app}</h1>
      <WhenLoaded from={props.from} what={props.what}>
        {() => null}
      </WhenLoaded>
      {props.children}
    </DoorFrame>
  );
}
