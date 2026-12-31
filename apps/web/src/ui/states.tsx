import type { ReactElement, ReactNode } from 'react';
import { texts } from './texts.js';

/** A list or a page with nothing in it yet: why, and what somebody can do. */
export function Empty(props: {
  readonly title?: string;
  readonly children: ReactNode;
  readonly action?: ReactNode;
}): ReactElement {
  return (
    <div className="ui-empty">
      {props.title === undefined ? null : <strong>{props.title}</strong>}
      <p>{props.children}</p>
      {props.action === undefined ? null : <div className="ui-buttons">{props.action}</div>}
    </div>
  );
}

/** Stands where something will be soon. `what` ends the sentence "Loading ...". */
export function Loading({ what }: { readonly what: string }): ReactElement {
  return (
    <div role="status">
      <span className="ui-unseen">{texts.loading(what)}</span>
      <div className="ui-loading" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
