import type { ReactElement } from 'react';
import { texts } from './texts.js';

interface Drawing {
  /** Lines, drawn with a pen of one width. */
  readonly lines?: string;
  /** A circle: its middle, its radius, and whether it is filled. */
  readonly circle?: readonly [x: number, y: number, radius: number, filled?: boolean];
}

const DRAWINGS = {
  needsYou: { circle: [10, 10, 5.5, true] },
  waiting: { circle: [10, 10, 5.7], lines: 'M10 6.8V10l2.2 1.4' },
  reply: { lines: 'M3.5 5.2h13v8H9l-3.4 3v-3H3.5z' },
  flag: { lines: 'M5.5 17V3.5h9l-2 3.2 2 3.3h-9' },
  closed: { lines: 'M3.5 5h13v10h-13z M3.8 5.4 16.2 14.7' },
  down: { lines: 'M5.5 8 10 12.5 14.5 8' },
  right: { lines: 'M8 5.5 12.5 10 8 14.5' },
  left: { lines: 'M12 5.5 7.5 10 12 14.5' },
  search: { circle: [9, 9, 4.7], lines: 'm12.6 12.6 3.6 3.6' },
  check: { lines: 'm4.5 10.5 3.6 3.6 7.4-8' },
  letter: { lines: 'M3 5h14v10H3z M3.4 5.4 10 11l6.6-5.6' },
  form: { lines: 'M5 3.5h10v13H5z M7.6 7h4.8M7.6 10h4.8M7.6 13h2.6' },
  warning: { lines: 'M10 3.5 17.5 16.5h-15z M10 8.2v3.9 M10 14.3v.1' },
  pen: { lines: 'M4 16l.8-3.4L13.6 3.8l2.6 2.6-8.8 8.8z' },
  settings: {
    circle: [10, 10, 2.3],
    lines:
      'M8.40 4.63L8.51 2.24L11.49 2.24L11.60 4.63L12.66 5.07L14.43 3.46L16.54 5.57L14.93 7.34L15.37 8.40L17.76 8.51L17.76 11.49L15.37 11.60L14.93 12.66L16.54 14.43L14.43 16.54L12.66 14.93L11.60 15.37L11.49 17.76L8.51 17.76L8.40 15.37L7.34 14.93L5.57 16.54L3.46 14.43L5.07 12.66L4.63 11.60L2.24 11.49L2.24 8.51L4.63 8.40L5.07 7.34L3.46 5.57L5.57 3.46L7.34 5.07Z',
  },
  cross: { lines: 'M5.5 5.5 14.5 14.5M14.5 5.5 5.5 14.5' },
  copy: { lines: 'M7 7h9.5v9.5H7z M4 13V3.5h9' },
  bell: { lines: 'M5.5 13.5V9a4.5 4.5 0 0 1 9 0v4.5l1.5 1.5H4z M8.7 17h2.6' },
  home: { lines: 'M3.5 9.5 10 4l6.5 5.5 M5.2 8.5V16h9.6V8.5' },
  list: { lines: 'M3.5 5.5h2M8 5.5h8.5M3.5 10h2M8 10h8.5M3.5 14.5h2M8 14.5h8.5' },
  person: { circle: [10, 7, 3], lines: 'M4.5 16.5c.6-3 2.7-4.5 5.5-4.5s4.9 1.5 5.5 4.5' },
  people: {
    circle: [7.5, 7, 2.7],
    lines:
      'M2.5 16c.5-2.8 2.4-4.2 5-4.2s4.5 1.4 5 4.2 M12.4 4.6a2.7 2.7 0 0 1 0 4.8 M14.3 12.2c1.8.5 2.9 1.8 3.2 3.8',
  },
  outside: { lines: 'M8.5 4.5h-4v11h11v-4M11.5 4h4.5v4.5M16 4 9.5 10.5' },
  stopped: { circle: [10, 10, 6.7], lines: 'M6.8 10h6.4' },
  server: { lines: 'M3.5 4h13v5h-13z M3.5 11h13v5h-13z M6.3 6.5h.1M6.3 13.5h.1' },
  key: { circle: [7, 10, 3.2], lines: 'M10.2 10H17M14.5 10v2.6' },
  plus: { lines: 'M10 4.5v11M4.5 10h11' },
  shield: { lines: 'M10 3.2 15.8 5v5c0 3.4-2.3 5.6-5.8 6.9C6.5 15.6 4.2 13.4 4.2 10V5z' },
  sent: { lines: 'M3 10.2 17 3.6l-4.4 13-3-5.4z M9.6 11.2 17 3.6' },
} as const satisfies Readonly<Record<string, Drawing>>;

export type IconName = keyof typeof DRAWINGS;

/** A small sign beside words. It says nothing by itself, so screen readers leave it out. */
export function Icon({ name }: { readonly name: IconName }): ReactElement {
  const { lines, circle }: Drawing = DRAWINGS[name];
  return (
    <svg
      className={`ui-icon ui-icon-${name}`}
      viewBox="0 0 20 20"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {circle === undefined ? null : (
        <circle
          cx={circle[0]}
          cy={circle[1]}
          r={circle[2]}
          {...(circle[3] === true ? { fill: 'currentColor', stroke: 'none' } : {})}
        />
      )}
      {lines === undefined ? null : <path d={lines} />}
    </svg>
  );
}

/** The sign and the name of the app. The sign is a list in which one line has been taken out. */
export function Brand(): ReactElement {
  return (
    <span className="ui-brand">
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      >
        <path d="M4 6h16M4 18h16M4 12h3.2M16.8 12H20" />
      </svg>
      <b>{texts.appName}</b>
    </span>
  );
}
