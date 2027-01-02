import { useId, type ReactElement, type ReactNode } from 'react';
import { Button } from './button.js';

/** Several buttons of which somebody presses one, each with what it does beside it. */
export function Presses(props: {
  /** What a screen reader calls the list. */
  readonly name: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="ui-measured">
      <ul className="ui-presses" aria-label={props.name}>
        {props.children}
      </ul>
    </div>
  );
}

/** One of `Presses`. A screen reader reads what it does with the name of the button. */
export function Press(props: {
  readonly label: string;
  readonly does: string;
  readonly onPress: () => void;
  /** What came of it. */
  readonly children?: ReactNode;
}): ReactElement {
  const id = useId();
  return (
    <li>
      <Button describedBy={id} wide onClick={props.onPress}>
        {props.label}
      </Button>
      <p id={id}>{props.does}</p>
      {props.children}
    </li>
  );
}
