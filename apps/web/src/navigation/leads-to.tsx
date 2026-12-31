import type { ReactElement } from 'react';
import { AppLink } from '../ui/index.js';

/** A button that leads to a page of the person. */
export function LeadsTo(props: {
  readonly personId: string;
  readonly page: (personId: string) => string;
  readonly look?: 'main' | 'plain';
  readonly label: string;
}): ReactElement {
  const { personId, page, look = 'main', label } = props;
  return (
    <div>
      <AppLink
        href={page(personId)}
        className={look === 'main' ? 'ui-button ui-button-main' : 'ui-button'}
      >
        {label}
      </AppLink>
    </div>
  );
}
