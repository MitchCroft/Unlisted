import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { useHeadings } from './heading-level.js';
import { Icon } from './icon.js';
import { Sign, Track, type TrackProps, type TrackSign } from './track.js';

/** `waits` is something that waits for the person, `app` something that only the app says. */
export type EventSign = TrackSign | 'waits' | 'app';

export interface EventProps {
  readonly title: string;
  readonly small?: string | undefined;
  /** What was written. Without it the event only tells. */
  readonly children?: ReactNode;
  readonly sign: EventSign;
  /** The day, as people read it. */
  readonly date?: string | undefined;
  readonly open?: boolean | undefined;
  readonly onToggle?: ((open: boolean) => void) | undefined;
}

function EventCard(props: {
  readonly event: EventProps;
  readonly withDate: boolean;
}): ReactElement {
  const { event, withDate } = props;
  const { title, small, children, sign, date, open, onToggle } = event;
  const className = `ui-event ui-event-${sign}`;
  const words = (
    <>
      <span>
        <b>{title}</b>
        {small === undefined ? null : <small>{small}</small>}
      </span>
      {withDate && date !== undefined ? <time>{date}</time> : null}
    </>
  );
  if (children === undefined) {
    return (
      <div className={className}>
        <p>{words}</p>
      </div>
    );
  }
  return (
    <details
      className={className}
      open={open}
      onToggle={(event) => onToggle?.(event.currentTarget.open)}
    >
      <summary>
        {words}
        <Icon name="down" />
      </summary>
      <div>{children}</div>
    </details>
  );
}

/** The newest events, without a line. */
export function EventCards({ events }: { readonly events: readonly KeyedEvent[] }): ReactElement {
  return (
    <ol className="ui-events">
      {events.map((event) => (
        <li key={event.key}>
          <EventCard event={event} withDate />
        </li>
      ))}
    </ol>
  );
}

export interface KeyedEvent extends EventProps {
  readonly key: string;
}

export type EventLineItem =
  | ({ readonly what: 'event' } & KeyedEvent)
  /** A long time without anything. */
  | { readonly what: 'pause'; readonly key: string; readonly says: string }
  | { readonly what: 'today'; readonly key: string; readonly date: string; readonly says: string }
  | {
      readonly what: 'next';
      readonly key: string;
      readonly sign: TrackSign;
      readonly date: string;
      readonly says: ReactNode;
    };

/** Everything that happened along one line, the oldest first, then today, then what comes next. */
export function EventLine(props: {
  readonly items: readonly EventLineItem[];
  /** It took the place of the button that asked for it, so the focus goes to its first event. */
  readonly startHere?: boolean;
}): ReactElement {
  const { items, startHere = false } = props;
  const first = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (startHere) first.current?.focus();
  }, [startHere]);
  return (
    <ol className="ui-measured ui-event-line">
      {items.map((item, at) => (
        <li
          key={item.key}
          className={`ui-event-line-${item.what}`}
          {...(startHere && at === 0 ? { ref: first, tabIndex: -1 } : {})}
        >
          {item.what === 'pause' ? null : <time>{item.date}</time>}{' '}
          <span className="ui-event-line-sign">
            {item.what === 'pause' ? null : item.what === 'today' ? (
              <i />
            ) : item.sign === 'waits' || item.sign === 'app' ? (
              <i className={`ui-event-line-${item.sign}`} />
            ) : (
              <Sign sign={item.sign} />
            )}
          </span>
          {item.what === 'event' ? <EventCard event={item} withDate={false} /> : <p>{item.says}</p>}
        </li>
      ))}
    </ol>
  );
}

/** What happened on each day, with the time at its side. */
export function DayList(props: {
  readonly days: readonly {
    readonly name: string;
    readonly lines: readonly {
      readonly key: string;
      readonly time: string;
      readonly says: ReactNode;
      /** Read out before a line that needs a look, which has a sign too. */
      readonly look?: string | undefined;
    }[];
  }[];
  /** The key of a line that took the place of the button that asked for it. The focus goes there. */
  readonly startAt?: string | undefined;
}): ReactElement {
  const { Section: Heading } = useHeadings();
  const { startAt } = props;
  const first = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (startAt !== undefined) first.current?.focus();
  }, [startAt]);
  return (
    <div className="ui-days">
      {props.days.map(({ name, lines }) => (
        <div key={name}>
          <Heading>{name}</Heading>
          <ul>
            {lines.map(({ key, time, says, look }) => (
              <li key={key} {...(key === startAt ? { ref: first, tabIndex: -1 } : {})}>
                <time>{time}</time>{' '}
                <div>
                  {look === undefined ? null : (
                    <>
                      <Icon name="warning" />
                      <span className="ui-unseen">{look}</span>{' '}
                    </>
                  )}
                  {says}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** The heading of the history, with how much of it is shown at its side. */
export function HistoryHead(props: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  const { Section: Heading } = useHeadings();
  return (
    <div className="ui-history-head">
      <Heading>{props.title}</Heading>
      {props.children}
    </div>
  );
}

/** Leads to the events before those that are shown. */
export function Earlier(props: {
  readonly children: ReactNode;
  readonly onPress: () => void;
}): ReactElement {
  return (
    <button type="button" className="ui-earlier" onClick={props.onPress}>
      <Icon name="down" />
      <span>{props.children}</span>
    </button>
  );
}

/** From the day that something began to its next date, in words and as a line. */
export function LifeLine(props: {
  readonly says: string;
  readonly from: string;
  readonly to: string;
  readonly track: TrackProps;
}): ReactElement {
  return (
    <div className="ui-life">
      <p>{props.says}</p>
      <div>
        <Track {...props.track} />
      </div>
      <p>
        <span>{props.from}</span> <span>{props.to}</span>
      </p>
    </div>
  );
}

/** Lines that a program wrote, each with its day, as plain text. */
export function EventNotes(props: {
  readonly notes: readonly { readonly date: string; readonly text: string }[];
}): ReactElement {
  return (
    <div className="ui-notes">
      {props.notes.map(({ date, text }, at) => (
        <p key={at}>
          <time>{date}</time> {text}
        </p>
      ))}
    </div>
  );
}
