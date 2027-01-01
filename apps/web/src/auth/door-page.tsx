import { useLayoutEffect, type ReactElement, type ReactNode } from 'react';
import { arrive } from '../pages/arrive.js';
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
