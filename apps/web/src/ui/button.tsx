import type { MouseEvent, ReactElement, ReactNode } from 'react';
import { Icon, type IconName } from './icon.js';

export interface ButtonProps {
  readonly children: ReactNode;
  /** Can be left out only for a button that sends a form. */
  readonly onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** `main` is the one thing to do here. `link` is for something small within a text. */
  readonly look?: 'plain' | 'main' | 'link';
  readonly size?: 'normal' | 'big' | 'small';
  /** As wide as what is around it. */
  readonly wide?: boolean;
  readonly icon?: IconName;
  readonly type?: 'button' | 'submit';
  readonly disabled?: boolean;
  /**
   * The id of what says why the button is off, with a `tabIndex` of -1. It is off as long as this is given.
   * Unlike with `disabled` the keys still reach it, a screen reader reads the reason with it, and a press
   * leads to the reason and does nothing else.
   */
  readonly offBecause?: string | undefined;
  /** The id of what says what the button does, so that a screen reader reads it too. */
  readonly describedBy?: string | undefined;
}

export function Button({
  children,
  onClick,
  look = 'plain',
  size = 'normal',
  wide = false,
  icon,
  type = 'button',
  disabled = false,
  offBecause,
  describedBy,
}: ButtonProps): ReactElement {
  const className =
    look === 'link'
      ? 'ui-link'
      : `ui-button ui-button-${look} ui-button-${size}${wide ? ' ui-button-wide' : ''}`;
  return (
    <button
      type={type}
      className={className}
      disabled={disabled}
      aria-disabled={offBecause === undefined ? undefined : true}
      aria-describedby={offBecause ?? describedBy}
      onClick={
        offBecause === undefined
          ? onClick
          : (event) => {
              event.preventDefault();
              document.getElementById(offBecause)?.focus();
            }
      }
    >
      {icon === undefined ? null : <Icon name={icon} />}
      {children}
    </button>
  );
}

/** Between two ways to do the same, each with a button of its own. */
export function Or({ children }: { readonly children: string }): ReactElement {
  return <p className="ui-or">{children}</p>;
}

/** Several buttons beside each other, which wrap on a phone. */
export function Buttons({ children }: { readonly children: ReactNode }): ReactElement {
  return <div className="ui-buttons">{children}</div>;
}
