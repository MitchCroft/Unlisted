import type { ReactElement, ReactNode } from 'react';
import { Icon } from './icon.js';

/**
 * What can stand on a line of time. `went`, `wrote` and `reminded` have happened, `counted` is a letter of which
 * nobody knows whether it went, and the other two are due.
 */
export type TrackSign = 'went' | 'counted' | 'wrote' | 'reminded' | 'reminder' | 'complain';

/** The size of each sign: its width, its height, and how round its corners are. */
const SIGNS: Readonly<Record<TrackSign, readonly [number, number, number]>> = {
  went: [9, 9, 4.5],
  counted: [9, 9, 4.5],
  wrote: [11, 9, 2],
  reminded: [9.5, 9.5, 0],
  reminder: [9, 9, 0],
  complain: [10, 10, 0],
};

const percent = (at: number): string => `${Math.max(0, Math.min(100, at)).toFixed(2)}%`;

function Mark({ sign, at }: { readonly sign: TrackSign; readonly at: number }): ReactElement {
  const [width, height, rx] = SIGNS[sign];
  return (
    <rect
      className={`ui-mark ui-mark-${sign}`}
      x={percent(at)}
      y="50%"
      width={width}
      height={height}
      rx={rx}
    />
  );
}

/** One of the signs by itself, beside words that say what it is. */
export function Sign({ sign }: { readonly sign: TrackSign }): ReactElement {
  return (
    <svg className="ui-sign" aria-hidden="true" focusable="false">
      <Mark sign={sign} at={50} />
    </svg>
  );
}

export interface TrackProps {
  /** From when to when something went on. All places are percentages of the width. */
  readonly from: number;
  readonly to: number;
  /** Until when somebody waits for what is next. */
  readonly ahead?: number | undefined;
  readonly signs: readonly { readonly sign: TrackSign; readonly at: number }[];
  /** A few words behind the end, such as "8 Jan". They are left out where there is no room for them. */
  readonly label?: string | undefined;
  readonly big?: boolean;
  /** A stroke for today. */
  readonly now?: number | undefined;
}

/** Where a line ends further to the right, words behind it would leave the page. */
const MOST_FOR_LABEL = 80;

/** A line of time. It says nothing by itself, so the same has to stand beside it in words. */
export function Track(props: TrackProps): ReactElement {
  const { from, to, ahead, signs, label, now, big = false } = props;
  const end = ahead ?? to;
  return (
    <svg className={`ui-track${big ? ' ui-track-big' : ''}`} aria-hidden="true" focusable="false">
      <line className="ui-track-past" x1={percent(from)} x2={percent(to)} y1="50%" y2="50%" />
      {ahead === undefined ? null : (
        <line className="ui-track-ahead" x1={percent(to)} x2={percent(ahead)} y1="50%" y2="50%" />
      )}
      {now === undefined ? null : (
        <line className="ui-track-now" x1={percent(now)} x2={percent(now)} y1="0" y2="100%" />
      )}
      {signs.map(({ sign, at }) => (
        <Mark key={`${sign} ${String(at)}`} sign={sign} at={at} />
      ))}
      {label === undefined || end > MOST_FOR_LABEL ? null : (
        <text x={percent(end)} dx={12} y="50%" dy={5}>
          {label}
        </text>
      )}
    </svg>
  );
}

/** What each sign on the lines means. */
export function TrackLegend(props: {
  readonly name: string;
  readonly signs: readonly { readonly sign: TrackSign; readonly says: string }[];
}): ReactElement {
  return (
    <ul className="ui-legend" aria-label={props.name}>
      {props.signs.map(({ sign, says }) => (
        <li key={sign}>
          <Sign sign={sign} />
          {says}
        </li>
      ))}
    </ul>
  );
}

/** Lines of time that share one scale, with the months above them and a stroke for today through all. */
export function TrackChart(props: {
  readonly months: readonly { readonly at: number; readonly name: string }[];
  readonly today: { readonly at: number; readonly name: string };
  readonly children: ReactNode;
}): ReactElement {
  const { months, today, children } = props;
  return (
    <div className="ui-chart">
      <div className="ui-chart-months">
        <svg aria-hidden="true" focusable="false">
          {months.map(({ at, name }) => (
            <g key={at}>
              <line x1={percent(at)} x2={percent(at)} y1="0" y2="100%" />
              <text x={percent(at)} dx={5} y={14}>
                {name}
              </text>
            </g>
          ))}
        </svg>
        <svg className="ui-chart-today" aria-hidden="true" focusable="false">
          <text x={percent(today.at)} dx={-6} y={14} textAnchor="end">
            {today.name}
          </text>
        </svg>
      </div>
      <svg className="ui-chart-now" aria-hidden="true" focusable="false">
        <line x1={percent(today.at)} x2={percent(today.at)} y1="0" y2="100%" />
      </svg>
      {children}
    </div>
  );
}

/** What a line in a list says beside its line of time. */
export function TrackRowInside(props: {
  readonly title: string;
  readonly text: string;
  readonly track: TrackProps | undefined;
  /** In place of the line where there is none. */
  readonly noTrack: string;
  readonly opens?: boolean;
}): ReactElement {
  const { title, text, track, noTrack, opens = false } = props;
  return (
    <>
      <span className="ui-track-row-words">
        <b>{title}</b> <span>{text}</span>
      </span>{' '}
      {track === undefined ? (
        <span className="ui-track-row-none">{noTrack}</span>
      ) : (
        <Track {...track} />
      )}
      {opens ? <Icon name="down" /> : null}
    </>
  );
}
