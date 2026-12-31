import type { ReactElement } from 'react';
import type { Bucket, StatusView } from '@unlisted/core';
import { Icon, type IconName } from './icon.js';
import { texts } from './texts.js';

/** The sign of each group of requests. The menu and the lists use the same ones. */
export const BUCKET_ICONS: Readonly<Record<Bucket, IconName>> = {
  needs_you: 'needsYou',
  needs_escalation: 'flag',
  waiting_on_broker: 'waiting',
  they_say_resolved: 'reply',
  closed: 'closed',
};

/** Where a request stands, in the words of the shared core. */
export function StatusLabel({ status }: { readonly status: StatusView }): ReactElement {
  const mapped = status.kind === 'mapped';
  return (
    <div className="ui-status">
      <p>
        <Icon name={mapped ? BUCKET_ICONS[status.bucket] : 'warning'} />
        <b>{mapped ? status.label : texts.unknownStatus}</b>
      </p>
      {mapped && status.note !== undefined ? <p className="ui-below">{status.note}</p> : null}
    </div>
  );
}
