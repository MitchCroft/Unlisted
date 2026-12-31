import {
  createContext,
  useContext,
  type AriaAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { texts } from './texts.js';

/**
 * Opens a page of the app without loading everything again. The part that decides which screen an address
 * shows gives it. Without it, links work as the browser does them.
 */
export const OpenPage = createContext<((href: string) => void) | undefined>(undefined);

export interface AppLinkProps extends AriaAttributes {
  readonly href: string;
  readonly children: ReactNode;
  readonly className?: string | undefined;
  /** For a page of somebody else, or one that should stay beside the app. It opens in a new tab. */
  readonly outside?: boolean;
}

/** Every link in the app. It is a real one, so it can be opened in another tab, copied and kept. */
export function AppLink({
  href,
  children,
  className = 'ui-link',
  outside = false,
  ...aria
}: AppLinkProps): ReactElement {
  const openPage = useContext(OpenPage);
  if (outside) {
    return (
      <a {...aria} href={href} className={className} target="_blank" rel="noopener noreferrer">
        {children} <span className="ui-unseen">{texts.opensOutside}</span>
      </a>
    );
  }
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    const elsewhere = event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
    if (openPage === undefined || elsewhere || event.defaultPrevented) return;
    event.preventDefault();
    openPage(href);
  };
  return (
    <a {...aria} href={href} className={className} onClick={open}>
      {children}
    </a>
  );
}
