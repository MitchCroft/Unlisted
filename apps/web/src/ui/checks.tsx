import type { ReactElement, ReactNode } from 'react';
import { Icon } from './icon.js';

/** What was looked at, one below the other, and whether each is right. */
export function Checks(props: {
  readonly name: string;
  readonly checks: readonly {
    readonly id: string;
    /** The title says what is wrong, because the sign is only for the eyes. */
    readonly isRight: boolean;
    readonly title: ReactNode;
    readonly text: string;
  }[];
}): ReactElement {
  return (
    <ul className="ui-checks" aria-label={props.name}>
      {props.checks.map(({ id, isRight, title, text }) => (
        <li key={id} className={isRight ? undefined : 'ui-check-wrong'}>
          <Icon name={isRight ? 'check' : 'warning'} />
          <div>
            <b>{title}</b>
            <p>{text}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
