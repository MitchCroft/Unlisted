import { useId, type ReactElement, type ReactNode } from 'react';
import { AppLink } from './app-link.js';
import { Icon } from './icon.js';
import { Track, TrackRowInside, type TrackProps } from './track.js';

interface TrackRowProps {
  readonly title: string;
  readonly text: string;
  readonly track: TrackProps | undefined;
  /** In place of the line where there is none. */
  readonly noTrack: string;
}

/** One line of a list with its line of time. It leads on. */
export function TrackRow(
  props: TrackRowProps & { readonly href: string; readonly current: boolean },
): ReactElement {
  const { href, current, ...inside } = props;
  return (
    <li>
      <AppLink href={href} className="ui-track-row" aria-current={current ? true : undefined}>
        <TrackRowInside {...inside} />
      </AppLink>
    </li>
  );
}

/** Several that share one line of time. A press shows which they are. */
export function TrackGroup(
  props: TrackRowProps & {
    readonly open: boolean;
    readonly onPress: () => void;
    /** `Row`s. */
    readonly children: ReactNode;
  },
): ReactElement {
  const id = useId();
  const { open, onPress, children, ...inside } = props;
  return (
    <li>
      <button
        type="button"
        className="ui-track-row"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={onPress}
      >
        <TrackRowInside {...inside} opens />
      </button>
      {open ? (
        <ul id={id} className="ui-track-group">
          {children}
        </ul>
      ) : null}
    </li>
  );
}

/** A date that comes: when, for how many, what then, and how far they are. It leads to them. */
export function DateRow(props: {
  readonly href: string;
  readonly date: string;
  readonly when: string;
  readonly who: string;
  readonly what: string;
  readonly track: TrackProps | undefined;
}): ReactElement {
  const { href, date, when, who, what, track } = props;
  return (
    <li>
      <AppLink href={href} className="ui-date-row">
        <span>
          <b>{date}</b> <span>{when}</span>
        </span>{' '}
        <span>
          <b>{who}</b> <span>{what}</span>
        </span>{' '}
        {track === undefined ? <span /> : <Track {...track} />}
        <Icon name="right" />
      </AppLink>
    </li>
  );
}
