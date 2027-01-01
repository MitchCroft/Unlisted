import { useId, type ReactElement, type ReactNode } from 'react';
import { AppLink } from './app-link.js';
import { useFocusOnNew } from './focus-on-new.js';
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
 * The one thing that a page is about, right below its title and larger than every other heading. For pages
 * that look the same but for this.
 */
export function Topic(props: {
  readonly icon: IconName;
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  const id = useId();
  const { Section: Heading } = useHeadings();
  return (
    <section className="ui-topic" aria-labelledby={id}>
      <Heading id={id}>
        <Icon name={props.icon} />
        {props.title}
      </Heading>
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
  readonly title?: string;
  readonly children: ReactNode;
}): ReactElement {
  const { Section: Heading } = useHeadings();
  return (
    <div className={`ui-card ui-card-${props.look ?? 'paper'}`}>
      {props.title === undefined ? null : <Heading>{props.title}</Heading>}
      {props.children}
    </div>
  );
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

/** What to do, one step after the other. */
export function Numbered({ steps }: { readonly steps: readonly ReactNode[] }): ReactElement {
  return (
    <ol className="ui-numbered">
      {steps.map((step, at) => (
        <li key={at}>{step}</li>
      ))}
    </ol>
  );
}

/** Short points within a text, without a box. */
export function PlainList({ points }: { readonly points: readonly string[] }): ReactElement {
  return (
    <ul className="ui-plain-list">
      {points.map((point, at) => (
        <li key={at}>{point}</li>
      ))}
    </ul>
  );
}

interface SheetFact {
  readonly name: string;
  readonly hint?: string;
  readonly value: ReactNode;
}

/** A whole letter on paper: who, to whom and when, and its words. */
export function LetterSheet(props: {
  readonly facts: readonly SheetFact[];
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Sheet facts={props.facts}>
      <LetterText>{props.children}</LetterText>
    </Sheet>
  );
}

/** The same with the words of a letter as they were written. */
export function LetterSheetOf(props: {
  readonly facts: readonly SheetFact[];
  readonly text: string;
  readonly marked?: readonly string[];
}): ReactElement {
  const { facts, ...words } = props;
  return (
    <Sheet facts={facts}>
      <PlainText {...words} />
    </Sheet>
  );
}

function Sheet(props: {
  readonly facts: readonly SheetFact[];
  readonly children: ReactNode;
}): ReactElement {
  return (
    <article className="ui-sheet">
      <dl>
        {props.facts.map(({ name, hint, value }) => (
          <div key={name}>
            <dt>{hint === undefined ? name : <Hint label={name} text={hint} />}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {props.children}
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

/**
 * Words that somebody else wrote, as plain text: each empty line begins a paragraph, and every other line
 * ends where it ended there. No link in it leads anywhere.
 */
export function PlainText(props: {
  readonly text: string;
  /** Marks these words wherever they stand, such as the name of the person. */
  readonly marked?: readonly string[];
}): ReactElement {
  const { text, marked = [] } = props;
  const pattern = patternOf(marked);
  return (
    <LetterText>
      {text.split(/\n\s*\n/).map((part, at) => (
        <p key={at} className="ui-as-written">
          {pattern === undefined
            ? part
            : part
                .split(pattern)
                .map((words, index) =>
                  index % 2 === 1 ? <mark key={index}>{words}</mark> : words,
                )}
        </p>
      ))}
    </LetterText>
  );
}

/** Finds each of these as a whole word, the longest first, and keeps what it has found when it splits. */
function patternOf(words: readonly string[]): RegExp | undefined {
  const found = words.filter((word) => word.trim() !== '');
  if (found.length === 0) return undefined;
  const any = found
    .toSorted((a, b) => b.length - a.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  return new RegExp(`(?<![\\p{L}\\p{N}])(${any})(?![\\p{L}\\p{N}])`, 'u');
}

/** Links below each other. Short ones are in two columns where there is room. */
export function LinkList(props: {
  /** One below the other in any case. */
  readonly long?: boolean;
  readonly links: readonly { readonly href: string; readonly label: string }[];
}): ReactElement {
  return (
    <ul className={props.long === true ? 'ui-links ui-links-long' : 'ui-links'}>
      {props.links.map(({ href, label }) => (
        <li key={label}>
          <AppLink href={href}>{label}</AppLink>
        </li>
      ))}
    </ul>
  );
}

export function Rows(props: {
  /** What a screen reader calls the list, where no heading above says it. */
  readonly name?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <ul className="ui-rows" aria-label={props.name}>
      {props.children}
    </ul>
  );
}

/** A part of a list that is itself the page, under a heading. */
export function ListPart(props: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  const id = useId();
  const { Section: Heading } = useHeadings();
  return (
    <section className="ui-list-part" aria-labelledby={id}>
      <Heading id={id}>{props.title}</Heading>
      {props.children}
    </section>
  );
}

/** Rows within a group that have something in common, such as the same date. */
export function RowPart(props: {
  readonly title: string;
  readonly count: number;
  readonly children: ReactNode;
}): ReactElement {
  const { Section: Heading } = useHeadings();
  const Inner = Heading === 'h2' ? 'h3' : 'h4';
  return (
    <div className="ui-row-part">
      <Inner>
        {props.title} <b>{props.count}</b>
      </Inner>
      {props.children}
    </div>
  );
}

/**
 * Shows the rest of a list. Put it directly below the `Rows`, also where they are whole: it then shows
 * nothing, and moves the focus to the first row that a press has added.
 */
export function ShowAll(props: {
  /** Whether some rows are left out now. */
  readonly isCut: boolean;
  readonly children: ReactNode;
  readonly onPress: () => void;
}): ReactElement | null {
  const focusOnNew = useFocusOnNew();
  if (!props.isCut) return null;
  return (
    <p className="ui-show-all">
      <button
        type="button"
        className="ui-link"
        onClick={({ currentTarget }) => {
          focusOnNew(currentTarget.parentElement?.previousElementSibling ?? null);
          props.onPress();
        }}
      >
        {props.children}
      </button>
    </p>
  );
}

/** Rows that belong together, under a heading that stays in sight while they are scrolled. */
export function RowGroup(props: {
  readonly title: string;
  readonly icon?: IconName;
  readonly count?: number;
  readonly hint?: string;
  /** Another kind of list than `Rows`, or several. */
  readonly bare?: boolean;
  /** Whether the rows stand further in than the heading. Left out, they do where it has an icon. */
  readonly indent?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const indent = props.indent ?? props.icon !== undefined;
  const id = useId();
  const { Section: Heading } = useHeadings();
  return (
    <section className={`ui-group${indent ? ' ui-group-in' : ''}`} aria-labelledby={id}>
      <Heading id={id}>
        {props.icon === undefined ? null : <Icon name={props.icon} />}
        {props.hint === undefined ? (
          props.title
        ) : (
          <Hint label={props.title} text={props.hint} />
        )}{' '}
        {props.count === undefined ? null : <b>{props.count}</b>}
      </Heading>
      {props.bare === true ? props.children : <Rows>{props.children}</Rows>}
    </section>
  );
}

interface RowProps {
  readonly title: string;
  readonly text?: string;
  /** Short, at the end of the row, such as a count or "On". */
  readonly end?: string;
  /** Before what stands at the end. */
  readonly endIcon?: IconName;
  /** It stands back behind the others, because nothing is to do about it. */
  readonly quiet?: boolean;
  /** It waits for the person, or needs a look. Its sign and what stands at its end say so in colour too. */
  readonly needsYou?: boolean;
  readonly icon?: IconName;
  /** It is left out: struck through, and still there. */
  readonly out?: boolean;
  /** Low and without lines between, for a list to go through quickly. */
  readonly compact?: boolean;
  /** What stands below the title is what counts, so it is as large as other text and gets a line of its own. */
  readonly told?: boolean;
  /** It is what the page shows beside the list. */
  readonly current?: boolean;
}

/**
 * One line of a list. It leads on (`href`), does something (`onPress`), or only tells. One that tells can have
 * a small button at its end (`action`), for what can be done with it.
 */
export function Row(
  props: RowProps &
    (
      | { readonly href: string; readonly onPress?: never; readonly action?: never }
      | { readonly onPress: () => void; readonly href?: never; readonly action?: never }
      | { readonly href?: never; readonly onPress?: never; readonly action?: ReactNode }
    ),
): ReactElement {
  const {
    title,
    text,
    end,
    icon,
    needsYou = false,
    compact = false,
    told = false,
    out = false,
    quiet = false,
    endIcon,
    current = false,
    href,
    onPress,
    action,
  } = props;
  const leads = href !== undefined || onPress !== undefined;
  const className = `ui-row${compact ? ' ui-row-compact' : ''}${leads ? ' ui-row-leads' : ''}${needsYou ? ' ui-row-needs-you' : ''}${out ? ' ui-row-out' : ''}${told ? ' ui-row-told' : ''}${quiet ? ' ui-row-quiet' : ''}`;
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
      {end === undefined ? null : (
        <span className="ui-row-end">
          {endIcon === undefined ? null : <Icon name={endIcon} />}
          {end}
        </span>
      )}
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
  return (
    <li className={className}>
      {inside}
      {action}
    </li>
  );
}
