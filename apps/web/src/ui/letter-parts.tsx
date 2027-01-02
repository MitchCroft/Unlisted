import { Fragment, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Button } from './button.js';
import { useHeadings } from './heading-level.js';
import { Icon } from './icon.js';
import { texts } from './texts.js';

/** How far something is that has a known number of steps. */
export function Progress(props: {
  readonly label: string;
  readonly done: number;
  readonly of: number;
}): ReactElement {
  const { label, done, of } = props;
  return (
    <div
      className="ui-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={of}
      aria-valuenow={done}
    >
      <span style={{ width: `${String(of === 0 ? 0 : (done / of) * 100)}%` }} />
    </div>
  );
}

/** A title with the buttons that go through a list one by one. The focus stays on the button. */
export function TitleWithSteps(props: {
  readonly children: ReactNode;
  /** The first one is 0. */
  readonly at: number;
  readonly count: number;
  /** Goes round at both ends. */
  readonly onStep: (at: number) => void;
}): ReactElement {
  const { children, at, count, onStep } = props;
  const step = (by: number, label: string, icon: 'left' | 'right') => (
    <button
      type="button"
      className="ui-button ui-button-step"
      aria-label={label}
      onClick={({ currentTarget }) => {
        onStep((at + by + count) % count);
        // Every new page takes the focus to its title. Whoever goes through the list stays here.
        setTimeout(() => {
          currentTarget.focus();
        });
      }}
    >
      <Icon name={icon} />
    </button>
  );
  return (
    <div className="ui-title-steps">
      {children}
      {count < 2 ? null : (
        <div className="ui-steps-within">
          {step(-1, texts.before, 'left')}
          <span role="status">
            {at + 1} {texts.of} {count}
          </span>
          {step(1, texts.next, 'right')}
        </div>
      )}
    </div>
  );
}

/** What somebody does outside the app, one step after the other. */
export function Steps(props: {
  readonly steps: readonly { readonly title: string; readonly children: ReactNode }[];
}): ReactElement {
  const { Section: Heading } = useHeadings();
  return (
    <div className="ui-card ui-card-soft">
      {props.steps.map(({ title, children }, at) => (
        <Fragment key={title}>
          <Heading>
            {at + 1}. {title}
          </Heading>
          {children}
        </Fragment>
      ))}
    </div>
  );
}

/** Sentences of a page, one paragraph below the other. */
export function Words({ children }: { readonly children: ReactNode }): ReactElement {
  return <div className="ui-paragraphs">{children}</div>;
}

/** What can be done with a letter, between its title and its words. */
export function LetterTools({ children }: { readonly children: ReactNode }): ReactElement {
  return <div className="ui-letter-tools">{children}</div>;
}

/** What somebody else wrote before the letter, with who and when as its title. */
export function TheirWords(props: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  const { Section: Heading } = useHeadings();
  return (
    <section className="ui-words" aria-label={props.title}>
      <Heading>{props.title}</Heading>
      {props.children}
    </section>
  );
}

/** Questions with their answers in a dialog, before something that cannot be undone. */
export function Before(props: {
  readonly rows: readonly { readonly name: string; readonly value: ReactNode }[];
}): ReactElement {
  return (
    <dl className="ui-before">
      {props.rows.map(({ name, value }) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Days, and what happens on each. */
export function Days(props: {
  readonly title: string;
  readonly days: readonly { readonly day: string; readonly until: string; readonly text: string }[];
}): ReactElement {
  const id = useId();
  const { Section: Heading } = useHeadings();
  return (
    <section className="ui-next-days" aria-labelledby={id}>
      <Heading id={id}>{props.title}</Heading>
      <ul className="ui-next-days-list">
        {props.days.map(({ day, until, text }) => (
          <li key={`${day} ${text}`}>
            <b>{day}</b> <span>{until}</span> <p>{text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface Piece {
  readonly name: string;
  readonly text: string;
  /** It gets a box of its own that scrolls. */
  readonly long?: boolean;
}

/** Texts to copy one by one, each as it is. */
export function ToCopy({ pieces }: { readonly pieces: readonly Piece[] }): ReactElement {
  return (
    <dl className="ui-to-copy">
      {pieces.map((piece) => (
        <CopyRow key={piece.name} {...piece} />
      ))}
    </dl>
  );
}

function CopyRow({ name, text, long = false }: Piece): ReactElement {
  const words = useRef<HTMLSpanElement>(null);
  const [came, setCame] = useState<'copied' | 'not-copied'>();
  const copy = async () => {
    try {
      // Without https, a browser has no clipboard, whatever its types say.
      await navigator.clipboard.writeText(text);
      setCame('copied');
    } catch {
      if (words.current !== null) window.getSelection()?.selectAllChildren(words.current);
      setCame('not-copied');
    }
  };
  return (
    <div className={long ? 'ui-copy-long' : undefined}>
      <dt>{name}</dt>
      <dd>
        {/* Long ones scroll, and the keys have to get there. */}
        <div
          tabIndex={long ? 0 : undefined}
          role={long ? 'group' : undefined}
          aria-label={long ? name : undefined}
        >
          <span ref={words}>{text}</span>
        </div>
      </dd>
      <dd className="ui-copy-press">
        <Button
          size="small"
          icon={came === 'copied' ? 'check' : 'copy'}
          onClick={() => void copy()}
        >
          <span role="status">{came === 'copied' ? texts.copied : texts.copy}</span>{' '}
          <span className="ui-unseen">{name}</span>
        </Button>
      </dd>
      {came === 'not-copied' ? (
        <dd className="ui-copy-by-hand">
          <p role="status">{texts.selectToCopy}</p>
        </dd>
      ) : null}
    </div>
  );
}

/**
 * Opens a new mail in the person's own mail program. Everything in the address is written so that no sign in
 * it can add another recipient or another field. If the address is not one plain address, there is no link.
 */
export function MailLink(props: {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly children: ReactNode;
}): ReactElement | null {
  const href = mailAddress(props);
  if (href === undefined) return null;
  return (
    <a className="ui-button" href={href}>
      <Icon name="letter" />
      {props.children}
    </a>
  );
}

function mailAddress(mail: {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}): string | undefined {
  const [name, host, ...more] = mail.to.trim().split('@');
  if (name === undefined || name === '' || host === undefined || host === '') return undefined;
  if (more.length > 0 || /[\s,;<>"]/.test(mail.to.trim())) return undefined;
  // A new line in a subject begins another field in some programs.
  const subject = mail.subject.replace(/[\r\n]+/g, ' ');
  // A mail has this kind of line end, and some programs show no other.
  const body = mail.text.replace(/\r?\n/g, '\r\n');
  const fields = `subject=${encode(subject)}&body=${encode(body)}`;
  return `mailto:${encode(name)}@${encode(host)}?${fields}`;
}

/** Half of a sign that needs two parts would make it fail, so that is replaced first. */
const encode = (text: string): string =>
  encodeURIComponent(text.replace(/\p{Surrogate}/gu, '\uFFFD'));
