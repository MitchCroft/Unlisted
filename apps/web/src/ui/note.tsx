import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Icon } from './icon.js';

interface NoteProps {
  /**
   * - `about` says something about the page.
   * - `done` says that something worked.
   * - `stopped` says that something is on hold and nothing is broken.
   * - `warning` needs attention.
   * - `error` is for failures, and `Problem` is what shows those.
   */
  readonly kind?: 'about' | 'done' | 'stopped' | 'warning' | 'error';
  readonly title?: ReactNode;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
  /** A screen reader does not read it out by itself. For what is there from the start. */
  readonly isQuiet?: boolean;
}

const SIGNS = {
  about: { icon: undefined, role: undefined },
  done: { icon: 'check', role: 'status' },
  stopped: { icon: 'stopped', role: 'status' },
  warning: { icon: 'warning', role: 'alert' },
  error: { icon: 'warning', role: 'alert' },
} as const;

/** Something to know, within the page. Its kind shows in its sign and its words, not only in its colour. */
export function Note({
  kind = 'about',
  title,
  children,
  actions,
  isQuiet = false,
}: NoteProps): ReactElement {
  const { icon, role } = SIGNS[kind];
  return (
    <div className={`ui-note ui-note-${kind}`} role={isQuiet ? undefined : role}>
      {icon === undefined ? null : <Icon name={icon} />}
      <div>
        {title === undefined ? null : <strong>{title}</strong>}
        <div>{children}</div>
        {actions === undefined ? null : <div className="ui-buttons">{actions}</div>}
      </div>
    </div>
  );
}

/**
 * A short message over the page, such as "Saved.", and one button at most. A screen reader reads only what
 * is put into a place that is there already, so a screen always shows this part, with or without a message.
 */
export function Said({ children }: { readonly children?: ReactNode }): ReactElement {
  return (
    <div className="ui-said" role="status">
      {children === undefined || children === null ? null : <div>{children}</div>}
    </div>
  );
}

const SAID_FOR = 5000;

/** The words for `Said`. They go away by themselves, or with `say()`. The same words again count anew. */
export function useSaid(): readonly [said: string | undefined, say: (words?: string) => void] {
  const [said, setSaid] = useState<{ readonly words: string }>();
  useEffect(() => {
    if (said === undefined) return;
    const timer = setInterval(() => {
      setSaid(undefined);
    }, SAID_FOR);
    return () => {
      clearInterval(timer);
    };
  }, [said]);
  const say = useCallback((words?: string) => {
    setSaid(words === undefined ? undefined : { words });
  }, []);
  return [said?.words, say];
}

/**
 * Says beside a button what came of it, and stays there. As with `Said`, a screen always shows this part,
 * with or without words.
 */
export function Outcome({ children }: { readonly children?: ReactNode }): ReactElement {
  return (
    <div className="ui-outcome" role="status">
      {children === undefined || children === null ? null : (
        <>
          <Icon name="check" />
          <div>{children}</div>
        </>
      )}
    </div>
  );
}
