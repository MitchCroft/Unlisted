import type { ReactElement, ReactNode } from 'react';
import { AppLink } from './app-link.js';
import { useHeadings } from './heading-level.js';
import { Icon } from './icon.js';
import { texts } from './texts.js';

/** The title of a list, or of what is open beside it. A screen can put the focus on it after a change. */
export function PageTitle(props: {
  readonly children: ReactNode;
  /** One or two sentences below it. */
  readonly lead?: ReactNode;
  /**
   * Where this belongs, if it is a page within what is open beside the list. A phone shows the way back of
   * `Columns` instead.
   */
  readonly up?: { readonly href: string; readonly label: string };
}): ReactElement {
  const { Title } = useHeadings();
  return (
    <div className="ui-title">
      <Title tabIndex={-1}>{props.children}</Title>
      {props.up === undefined ? null : (
        <div className="ui-up">
          <AppLink href={props.up.href}>
            <Icon name="left" />
            <span className="ui-unseen">{texts.backTo}</span> {props.up.label}
          </AppLink>
        </div>
      )}
      {props.lead === undefined ? null : <p>{props.lead}</p>}
    </div>
  );
}
