import { useCallback, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { AppLink } from './app-link.js';
import { Button } from './button.js';
import { useHeadings } from './heading-level.js';
import { Brand, Icon } from './icon.js';
import { useNarrow } from './narrow.js';
import { texts } from './texts.js';

/** One part of the page, as the menu shows it. */
export interface Step {
  /** The same as that of its `StepPart`. */
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
  /** Below its title, such as "To do". */
  readonly says?: string;
}

export interface StepsFrameProps {
  /** What the steps are parts of, for a screen reader. */
  readonly name: string;
  readonly steps: readonly Step[];
  /** At the top, where there is no room for the menu, such as "1 of 2 parts done". */
  readonly count: string;
  /** At the foot of the menu. */
  readonly foot: ReactNode;
  /** What comes out of the page. It stands beside it, and a phone shows one of the two. */
  readonly beside: {
    readonly title: string;
    /** The button that shows it on a phone, and the one that goes back. */
    readonly show: string;
    readonly back: string;
    readonly content: ReactNode;
  };
  readonly children: ReactNode;
}

/** A page with several parts to fill in, all on it, and a menu that leads to each of them. */
export function StepsFrame(props: StepsFrameProps): ReactElement {
  const { name, steps, count, foot, beside, children } = props;
  const content = useId();
  const [open, setOpen] = useState(false);
  const narrow = useNarrow();
  const alone = narrow && open;
  const main = useRef<HTMLElement>(null);
  const [current, look] = useCurrentPart(main, steps[0]?.id);
  const BesideTitle = alone ? 'h1' : 'h2';
  return (
    <div className="ui-app">
      <a className="ui-skip" href={`#${content}`}>
        {texts.skip}
      </a>
      <div className="ui-steps">
        <header className="ui-top">
          <Brand />
          <span className="ui-steps-count">{count}</span>
          <Button
            size="small"
            onClick={() => {
              setOpen(!open);
            }}
          >
            {open ? beside.back : beside.show}
          </Button>
        </header>
        <nav className="ui-side" aria-label={name}>
          <Brand />
          <ol>
            {steps.map(({ id, title, done, says }, at) => (
              <li key={id}>
                <AppLink
                  href={`#${id}`}
                  className="ui-step"
                  aria-current={id === current ? 'step' : undefined}
                >
                  <i className={done ? 'ui-step-done' : undefined}>
                    {done ? <Icon name="check" /> : at + 1}
                  </i>{' '}
                  <span>
                    {title} {says === undefined ? null : <small>{says}</small>}
                  </span>
                </AppLink>
              </li>
            ))}
          </ol>
          <div className="ui-steps-foot">{foot}</div>
        </nav>
        <main id={content} tabIndex={-1} ref={main} onScroll={look} hidden={alone}>
          <div>{children}</div>
        </main>
        <aside className="ui-pane" aria-label={beside.title} hidden={narrow && !open}>
          <div className="ui-pane-inside">
            <BesideTitle className="ui-beside-title">{beside.title}</BesideTitle>
            {beside.content}
          </div>
        </aside>
      </div>
    </div>
  );
}

/** One of the parts. The menu leads to its title. */
export function StepPart(props: {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly lead?: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  const { id, number, title, lead, children } = props;
  const { Section: Heading } = useHeadings();
  return (
    <section className="ui-step-part" aria-labelledby={id}>
      <Heading id={id} tabIndex={-1}>
        <span>{number}</span> {title}
      </Heading>
      {lead === undefined ? null : <p className="ui-step-lead">{lead}</p>}
      {children}
    </section>
  );
}

/** How far below the top of the page a part has to come to be the one that somebody reads. */
const READING = 140;

/** The part that somebody is reading, and what has to be called when the page is scrolled. */
function useCurrentPart(
  main: { readonly current: HTMLElement | null },
  first: string | undefined,
): readonly [string | undefined, () => void] {
  const [current, setCurrent] = useState(first);
  const look = useCallback(() => {
    const page = main.current;
    if (page === null) return;
    const titles = [...page.querySelectorAll<HTMLElement>('.ui-step-part > [id]')];
    const top = page.getBoundingClientRect().top + READING;
    const reached = titles.filter((title) => title.getBoundingClientRect().top <= top);
    const atEnd = page.scrollTop > 0 && page.scrollTop + page.clientHeight >= page.scrollHeight - 4;
    setCurrent((atEnd ? titles : reached).at(-1)?.id ?? titles[0]?.id);
  }, [main]);
  return [current, look];
}
