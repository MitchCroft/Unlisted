import { useId, type ReactElement, type ReactNode } from 'react';
import { AppLink } from './app-link.js';
import { useHeadings } from './heading-level.js';
import { Hint } from './hint.js';
import { Icon, type IconName } from './icon.js';

/** A part of a page with a heading of its own. */
export function Section(props: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  const id = useId();
  const { Section: Heading } = useHeadings();
  return (
    <section className="ui-section" aria-labelledby={id}>
      <Heading id={id}>{props.title}</Heading>
      {props.children}
    </section>
  );
}

/**
 * Something that stands out from the page: `paper` holds a thing, `soft` is where something is to do, and
 * `outlined` is what nobody may miss.
 */
export function Card(props: {
  readonly look?: 'paper' | 'soft' | 'outlined';
  readonly children: ReactNode;
}): ReactElement {
  return <div className={`ui-card ui-card-${props.look ?? 'paper'}`}>{props.children}</div>;
}

/** Names with their values, one pair below the other. */
export function Facts(props: {
  readonly facts: readonly {
    readonly name: string;
    readonly hint?: string;
    readonly value: ReactNode;
  }[];
}): ReactElement {
  return (
    <div className="ui-measured">
      <dl className="ui-facts">
        {props.facts.map(({ name, hint, value }) => (
          <div key={name}>
            <dt>{hint === undefined ? name : <Hint label={name} text={hint} />}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** What only some people need, closed until somebody opens it. */
export function Details(props: {
  readonly summary: string;
  /** Set apart from what is around it, for a part of a form. */
  readonly boxed?: boolean;
  /** Give both where the screen has to open it, such as for a field in it that is wrong. */
  readonly open?: boolean;
  readonly onToggle?: (open: boolean) => void;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <details
      className={props.boxed === true ? 'ui-details ui-details-boxed' : 'ui-details'}
      open={props.open}
      onToggle={(event) => props.onToggle?.(event.currentTarget.open)}
    >
      <summary>{props.summary}</summary>
      <div>{props.children}</div>
    </details>
  );
}

/** A command to copy. One press selects it whole. */
export function Command({ children }: { readonly children: string }): ReactElement {
  return <code className="ui-command">{children}</code>;
}

/** What somebody has to read, one point after the other. `first` begins the sentence and stands out. */
export function Points(props: {
  readonly points: readonly { readonly first: string; readonly rest: string }[];
}): ReactElement {
  return (
    <ul className="ui-points">
      {props.points.map(({ first, rest }) => (
        <li key={first}>
          <b>{first}</b> {rest}
        </li>
      ))}
    </ul>
  );
}

/** A whole letter on paper: who, to whom and when, and its words. */
export function LetterSheet(props: {
  readonly facts: readonly { readonly name: string; readonly value: ReactNode }[];
  readonly children: ReactNode;
}): ReactElement {
  return (
    <article className="ui-sheet">
      <dl>
        {props.facts.map(({ name, value }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <LetterText>{props.children}</LetterText>
    </article>
  );
}

/** What a letter tells about the person, or what is still missing there. */
export function Told(props: { readonly value: string; readonly missing: string }): ReactElement {
  const { value, missing } = props;
  return value === '' ? <span className="ui-gap">{missing}</span> : <mark>{value}</mark>;
}

/** The words of a letter or of a reply, in the type of a letter. */
export function LetterText({ children }: { readonly children: ReactNode }): ReactElement {
  return <div className="ui-letter">{children}</div>;
}

export function Rows({ children }: { readonly children: ReactNode }): ReactElement {
  return <ul className="ui-rows">{children}</ul>;
}

/** Rows that belong together, under a heading that stays in sight while they are scrolled. */
export function RowGroup(props: {
  readonly title: string;
  readonly icon?: IconName;
  readonly count?: number;
  readonly children: ReactNode;
}): ReactElement {
  const id = useId();
  const { Section: Heading } = useHeadings();
  return (
    <section className="ui-group" aria-labelledby={id}>
      <Heading id={id}>
        {props.icon === undefined ? null : <Icon name={props.icon} />}
        {props.title} {props.count === undefined ? null : <b>{props.count}</b>}
      </Heading>
      <Rows>{props.children}</Rows>
    </section>
  );
}

interface RowProps {
  readonly title: string;
  readonly text?: string;
  /** Short, at the end of the row, such as a count or "On". */
  readonly end?: string;
  /** It waits for the person, or needs a look. Its sign and what stands at its end say so in colour too. */
  readonly needsYou?: boolean;
  readonly icon?: IconName;
  /** Low and without lines between, for a list to go through quickly. */
  readonly compact?: boolean;
  /** It is what the page shows beside the list. */
  readonly current?: boolean;
}

/** One line of a list. It leads on (`href`), does something (`onPress`), or only tells. */
export function Row(
  props: RowProps &
    (
      | { readonly href: string; readonly onPress?: never }
      | { readonly onPress: () => void; readonly href?: never }
      | { readonly href?: never; readonly onPress?: never }
    ),
): ReactElement {
  const {
    title,
    text,
    end,
    icon,
    needsYou = false,
    compact = false,
    current = false,
    href,
    onPress,
  } = props;
  const leads = href !== undefined || onPress !== undefined;
  const className = `ui-row${compact ? ' ui-row-compact' : ''}${leads ? ' ui-row-leads' : ''}${needsYou ? ' ui-row-needs-you' : ''}`;
  const inside = (
    <>
      {icon === undefined ? null : <Icon name={icon} />}
      <span className="ui-row-main">
        <b>{title}</b>
        {text === undefined ? null : (
          <>
            {' '}
            <span>{text}</span>
          </>
        )}
      </span>{' '}
      {end === undefined ? null : <span className="ui-row-end">{end}</span>}
      {leads && !compact ? <Icon name="right" /> : null}
    </>
  );
  const marked = { className, 'aria-current': current ? true : undefined } as const;
  if (href !== undefined) {
    return (
      <li>
        <AppLink href={href} {...marked}>
          {inside}
        </AppLink>
      </li>
    );
  }
  if (onPress !== undefined) {
    return (
      <li>
        <button type="button" onClick={onPress} {...marked}>
          {inside}
        </button>
      </li>
    );
  }
  return <li className={className}>{inside}</li>;
}
