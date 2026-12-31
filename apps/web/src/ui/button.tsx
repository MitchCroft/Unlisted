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
}: ButtonProps): ReactElement {
  const className =
    look === 'link'
      ? 'ui-link'
      : `ui-button ui-button-${look} ui-button-${size}${wide ? ' ui-button-wide' : ''}`;
  return (
    <button type={type} className={className} onClick={onClick} disabled={disabled}>
      {icon === undefined ? null : <Icon name={icon} />}
      {children}
    </button>
  );
}

/** Several buttons beside each other, which wrap on a phone. */
export function Buttons({ children }: { readonly children: ReactNode }): ReactElement {
  return <div className="ui-buttons">{children}</div>;
}
