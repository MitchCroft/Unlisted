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
  /** For the web page of somebody else. It opens in a new tab. */
  readonly outside?: boolean;
}

/**
 * Whether a link may lead there. Some addresses come from companies, and one can start a script or another
 * program instead of opening a page. The browser's own reader decides, because it skips spaces and tabs
 * that would hide such an address from a simple look.
 */
function mayOpen(href: string, outside: boolean): boolean {
  if (outside) return URL.canParse(href) && /^https?:$/.test(new URL(href).protocol);
  // `//example.org` looks like a path and is another server.
  const app = 'https://app.invalid';
  return /^[/#]/.test(href) && URL.canParse(href, app) && new URL(href, app).origin === app;
}

/**
 * Every link in the app. It is a real one, so it can be opened in another tab, copied and kept. If the
 * address is not of the kind that is asked for, only the words are there.
 */
export function AppLink({
  href,
  children,
  className = 'ui-link',
  outside = false,
  ...aria
}: AppLinkProps): ReactElement {
  const openPage = useContext(OpenPage);
  if (!mayOpen(href, outside)) return <span>{children}</span>;
  if (outside) {
    const label = aria['aria-label'];
    // A label replaces the words within, so it has to say this too.
    const said = label === undefined ? {} : { 'aria-label': `${label} ${texts.opensOutside}` };
    return (
      <a
        {...aria}
        {...said}
        href={href}
        className={className}
        target="_blank"
        rel="noopener noreferrer"
      >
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
