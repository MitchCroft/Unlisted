import { useId, useState, type ReactElement, type ReactNode } from 'react';
import { AppLink } from './app-link.js';
import { Question } from './dialog.js';
import { TitleLevel } from './heading-level.js';
import { Brand, Icon, type IconName } from './icon.js';
import { useNarrow } from './narrow.js';
import { Said } from './note.js';
import { Row, Rows } from './rows.js';
import { texts } from './texts.js';

/** One place in the menu. */
export interface Place {
  readonly href: string;
  readonly label: string;
  /** A shorter name for the menu of a phone. */
  readonly shortLabel?: string;
  readonly icon: IconName;
  /** What waits there, in words where a number alone says too little: "4 to do". */
  readonly count?: string;
  /** The same as a number, for a phone. */
  readonly badge?: string;
  /** Places within this one. A phone does not show them. */
  readonly places?: readonly Place[];
  /** Only for the foot of the menu: on a phone it is a sign at the top. */
  readonly top?: boolean;
}

/** Somebody else whose requests this account can see. */
export interface OtherPerson {
  readonly href: string;
  readonly name: string;
  /** Such as "1 thing to do". */
  readonly says: string;
}

export interface FrameProps {
  readonly person: { readonly name: string; readonly role: string };
  readonly others: readonly OtherPerson[];
  readonly addPerson?: string;
  readonly places: readonly Place[];
  readonly foot: readonly Place[];
  /** The address of the place that is shown now. */
  readonly current: string;
  /** Something that every page shows at its top, such as practice mode. */
  readonly banner?: ReactNode;
  readonly children: ReactNode;
}

const spoken = ({ label, count }: Place) => (count === undefined ? label : `${label}, ${count}`);

/** Everything around a page for somebody who is signed in. */
export function Frame(props: FrameProps): ReactElement {
  const { person, others, addPerson, places, foot, current, banner, children } = props;
  const content = useId();
  const [choosing, setChoosing] = useState(false);
  const here = (href: string) => (href === current ? 'page' : undefined);
  const within = ({ href, places: inner = [] }: Place) =>
    [href, ...inner.map((place) => place.href)].includes(current) ? 'page' : undefined;

  const place = (shown: Place, className: string) => (
    <AppLink
      key={shown.href}
      href={shown.href}
      className={className}
      aria-current={here(shown.href)}
    >
      <Icon name={shown.icon} />
      <span>{shown.label}</span> {shown.count === undefined ? null : <b>{shown.count}</b>}
    </AppLink>
  );

  return (
    <div className="ui-app">
      <a className="ui-skip" href={`#${content}`}>
        {texts.skip}
      </a>
      {banner}
      <div className="ui-frame">
        <header className="ui-top">
          <Brand />
          <button
            type="button"
            className="ui-top-person"
            onClick={() => {
              setChoosing(true);
            }}
          >
            <span className="ui-unseen">{texts.requestsOf}</span>{' '}
            <span className="ui-top-name">{person.name}</span>
            <Icon name="down" />
          </button>
          {foot
            .filter(({ top }) => top === true)
            .map((shown) => (
              <AppLink
                key={shown.href}
                href={shown.href}
                className="ui-top-place"
                aria-label={spoken(shown)}
                aria-current={here(shown.href)}
              >
                <Icon name={shown.icon} />
                {shown.badge === undefined ? null : <i className="ui-dot" />}
              </AppLink>
            ))}
        </header>
        <nav className="ui-side" aria-label={texts.mainMenu}>
          <Brand />
          <div className="ui-side-person">
            <span className="ui-unseen">{texts.requestsOf}</span> <b>{person.name}</b>
            <span>{person.role}</span>
          </div>
          {places.map((shown) => (
            <div key={shown.href}>
              {place(shown, 'ui-place')}
              {shown.places === undefined ? null : (
                <div className="ui-places-within" role="group" aria-label={shown.label}>
                  {shown.places.map((inner) => place(inner, 'ui-place ui-place-small'))}
                </div>
              )}
            </div>
          ))}
          {others.length === 0 && addPerson === undefined ? null : (
            <div className="ui-others" role="group" aria-label={texts.otherPeople}>
              <p>{texts.otherPeople}</p>
              {others.map((other) => (
                <AppLink key={other.href} href={other.href} className="ui-place ui-place-person">
                  <Icon name="person" />
                  <span>
                    <b>{other.name}</b> <span>{other.says}</span>
                  </span>{' '}
                </AppLink>
              ))}
              {addPerson === undefined ? null : (
                <AppLink href={addPerson} className="ui-place ui-place-add">
                  <Icon name="plus" />
                  <span>{texts.addPerson}</span>
                </AppLink>
              )}
            </div>
          )}
          <div className="ui-foot">{foot.map((shown) => place(shown, 'ui-place'))}</div>
        </nav>
        <main id={content} tabIndex={-1}>
          {children}
        </main>
        <nav className="ui-tabs" aria-label={texts.mainMenu}>
          {places.map((shown) => (
            <AppLink
              key={shown.href}
              href={shown.href}
              className="ui-tab"
              // The words that it shows come first, for whoever says them aloud to press it.
              aria-label={spoken({ ...shown, label: shown.shortLabel ?? shown.label })}
              aria-current={within(shown)}
            >
              <span>
                <Icon name={shown.icon} />
              </span>
              {shown.shortLabel ?? shown.label}{' '}
              {shown.badge === undefined ? null : <em>{shown.badge}</em>}
            </AppLink>
          ))}
        </nav>
      </div>
      {choosing ? (
        <Question
          title={texts.whoseRequests}
          onClose={() => {
            setChoosing(false);
          }}
        >
          <div
            onClick={(event) => {
              // The page changes to that person, and this frame stays.
              if (event.target instanceof Element && event.target.closest('a')) setChoosing(false);
            }}
          >
            <Rows>
              <Row title={person.name} text={person.role} end={texts.shownNow} current />
              {others.map((other) => (
                <Row key={other.href} href={other.href} title={other.name} text={other.says} />
              ))}
              {addPerson === undefined ? null : (
                <Row href={addPerson} title={texts.addPerson} icon="plus" />
              )}
            </Rows>
          </div>
        </Question>
      ) : null}
    </div>
  );
}

export interface ColumnsProps {
  /** The list, or the whole page where nothing opens beside it. */
  readonly list: ReactNode;
  /** `narrow` is for a list of short names, `wide` for one that is itself the page. */
  readonly width?: 'narrow' | 'normal' | 'wide';
  readonly pane?: {
    readonly name: string;
    /** On a phone, the way back to the list. */
    readonly back: { readonly href: string; readonly label: string };
    /** On a phone: whether somebody opened it. A computer always shows it. */
    readonly open: boolean;
  };
  /**
   * Stays below the list while that is scrolled, such as the button for all of it. Give `null` where the page
   * can have one and has none now, so that the list stays the same and keeps the focus.
   */
  readonly foot?: ReactNode;
  /**
   * For a page with `foot`: a short message from `useSaid`. It stands above the foot, so that it never covers
   * a button there, and on a phone it is in whichever of the two is shown.
   */
  readonly said?: string | undefined;
  /** What the pane shows. */
  readonly children?: ReactNode;
}

/** The content of a page: a list, and what is open beside it. A phone shows one of the two. */
export function Columns(props: ColumnsProps): ReactElement {
  const { list, width = 'normal', pane, foot, said, children } = props;
  const narrow = useNarrow();
  const alone = narrow && pane?.open === true;
  return (
    <div className={`ui-columns ui-columns-${pane === undefined ? 'one' : width}`}>
      {foot === undefined ? (
        <div className="ui-list" hidden={alone}>
          {list}
        </div>
      ) : (
        <div className="ui-list-side" hidden={alone}>
          <div className="ui-list">{list}</div>
          <Said>{said}</Said>
          {foot === null ? null : <div className="ui-list-foot">{foot}</div>}
        </div>
      )}
      {pane === undefined ? null : (
        <section className="ui-pane" aria-label={pane.name} hidden={narrow && !pane.open}>
          <p className="ui-back">
            <AppLink href={pane.back.href}>
              <Icon name="left" />
              <span className="ui-unseen">{texts.backTo}</span> {pane.back.label}
            </AppLink>
          </p>
          <div className="ui-pane-inside">
            <TitleLevel value={alone ? 1 : 2}>{children}</TitleLevel>
          </div>
          {foot !== undefined && narrow ? <Said>{said}</Said> : null}
        </section>
      )}
    </div>
  );
}

/** Beside a page of several steps, for `aside` of `DoorFrame`: which one it is. Nobody can press them. */
export function DoorSteps(props: {
  /** What they are the steps of, for a screen reader. */
  readonly name: string;
  readonly steps: readonly string[];
  /** The first one is 0. */
  readonly current: number;
}): ReactElement {
  return (
    <ol className="ui-door-steps" aria-label={props.name}>
      {props.steps.map((step, at) => (
        <li key={step} className="ui-step" aria-current={at === props.current ? 'step' : undefined}>
          <i className={at < props.current ? 'ui-step-done' : undefined}>
            {at < props.current ? <Icon name="check" /> : at + 1}
          </i>{' '}
          <span>{step}</span>
        </li>
      ))}
    </ol>
  );
}

/** The frame before somebody is signed in: the name of the app, and one thing to do. */
export function DoorFrame(props: {
  /** Below the name of the app, such as the steps of the first start. */
  readonly aside?: ReactNode;
  readonly banner?: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="ui-app">
      {props.banner}
      <div className="ui-door">
        <header>
          <Brand />
          {props.aside}
        </header>
        <main>
          <div>{props.children}</div>
        </main>
      </div>
    </div>
  );
}
