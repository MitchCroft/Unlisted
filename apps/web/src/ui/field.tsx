import {
  useId,
  type HTMLInputAutoCompleteAttribute,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Hint } from './hint.js';
import { Icon } from './icon.js';
import { WithCode, type SentenceWithCode } from './problem.js';

/**
 * One or two sentences for the hint, with the address in the guide that says more if there is one. Or the
 * reason why the field needs none. That reason is not shown.
 */
export type FieldHint =
  string | { readonly text: string; readonly learnMore: string } | { readonly noneBecause: string };

/** What is wrong and what to type. A code is needed only where the answer comes from outside. */
export type FieldError = string | SentenceWithCode;

interface FieldProps {
  readonly label: string;
  /** Asked for each field, so that nobody forgets it. */
  readonly hint: FieldHint;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: FieldError | undefined;
  /** What somebody has to know, so it is always in sight. */
  readonly below?: string;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  /** What the browser may fill in. Nothing, unless a screen says so. */
  readonly autoComplete?: HTMLInputAutoCompleteAttribute;
  /** For a code or a password: nothing in the browser or on a phone corrects it or checks its spelling. */
  readonly exact?: boolean;
}

export function ErrorText(props: {
  readonly id: string;
  readonly error: FieldError;
}): ReactElement {
  const { id, error } = props;
  return (
    <p className="ui-error" id={id}>
      <Icon name="warning" />
      <span>{typeof error === 'string' ? error : <WithCode {...error} />}</span>
    </p>
  );
}

/** The ids of the texts that describe a control: its error first, then the explanation. */
export function describe(
  id: string,
  error: FieldError | undefined,
  explanation: string | undefined,
): { 'aria-invalid'?: true; 'aria-describedby'?: string } {
  const ids = [
    ...(error === undefined ? [] : [`${id}-error`]),
    ...(explanation === undefined ? [] : [`${id}-below`]),
  ];
  return {
    ...(error === undefined ? {} : { 'aria-invalid': true }),
    ...(ids.length === 0 ? {} : { 'aria-describedby': ids.join(' ') }),
  };
}

/** The label, the hint, the error and the text below, around any control. */
function Around(
  props: Pick<FieldProps, 'label' | 'hint' | 'error' | 'below'> & {
    readonly id: string;
    readonly children: ReactNode;
  },
): ReactElement {
  const { id, label, hint, error, below, children } = props;
  const texts = typeof hint === 'string' ? { text: hint } : 'text' in hint ? hint : undefined;
  const name = <label htmlFor={id}>{label}</label>;
  return (
    <div className="ui-field">
      {texts === undefined ? name : <Hint label={name} about={label} {...texts} />}
      {children}
      {error === undefined ? null : <ErrorText id={`${id}-error`} error={error} />}
      {below === undefined ? null : (
        <p className="ui-below" id={`${id}-below`}>
          {below}
        </p>
      )}
    </div>
  );
}

/**
 * Short fields that belong together, beside each other. The first is as wide as the others together on a
 * phone. The error of each stands below all of them, so it has to say what it is about.
 */
export function FieldGroup(props: {
  readonly label: string;
  readonly hint: string;
  /** What somebody has to know, so it is always in sight. */
  readonly below?: string;
  readonly children: ReactNode;
}): ReactElement {
  const id = useId();
  return (
    <div className="ui-field" role="group" aria-labelledby={id}>
      <Hint label={<b id={id}>{props.label}</b>} about={props.label} text={props.hint} />
      <div className="ui-field-group">{props.children}</div>
      {props.below === undefined ? null : <p className="ui-below">{props.below}</p>}
    </div>
  );
}

/** Two fields that belong together, beside each other where there is room. Each keeps its own error. */
export function FieldPair({ children }: { readonly children: ReactNode }): ReactElement {
  return <div className="ui-field-pair">{children}</div>;
}

export function TextField({
  type = 'text',
  ...props
}: Omit<FieldProps, 'onChange'> & {
  readonly type?: 'text' | 'email' | 'password' | 'url';
} & (
    | { readonly onChange: FieldProps['onChange']; readonly readOnly?: never }
    /** It only shows something, which can be selected, and a password manager sees what it is. */
    | { readonly readOnly: true; readonly onChange?: never }
  )): ReactElement {
  const id = useId();
  const { value, onChange, error, below, disabled, placeholder, autoComplete = 'off' } = props;
  const { exact = false, readOnly = false } = props;
  return (
    <Around {...props} id={id}>
      <input
        {...describe(id, error, below)}
        className="ui-input"
        id={id}
        type={type}
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        placeholder={placeholder}
        autoComplete={autoComplete}
        {...(exact ? { spellCheck: false, autoCapitalize: 'none', autoCorrect: 'off' } : {})}
        onChange={(event) => {
          onChange?.(event.target.value);
        }}
      />
    </Around>
  );
}

/** A field for several lines. */
export function TextArea({ rows, ...props }: FieldProps & { readonly rows: number }): ReactElement {
  const id = useId();
  const { value, onChange, error, below, disabled, placeholder, autoComplete = 'off' } = props;
  return (
    <Around {...props} id={id}>
      <textarea
        {...describe(id, error, below)}
        className="ui-input"
        id={id}
        rows={rows}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete={autoComplete}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </Around>
  );
}

/** A list to choose one thing from, for more than a few. For a few, use `Choices`. */
export function SelectField({
  options,
  ...props
}: Omit<FieldProps, 'placeholder'> & {
  readonly options: readonly { readonly value: string; readonly label: string }[];
}): ReactElement {
  const id = useId();
  const { value, onChange, error, below, disabled, autoComplete = 'off' } = props;
  return (
    <Around {...props} id={id}>
      <select
        {...describe(id, error, below)}
        className="ui-input"
        id={id}
        value={value}
        disabled={disabled}
        autoComplete={autoComplete}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Around>
  );
}

/** Finds something in a list. It is part of no form, so its label stands in it and it needs no hint. */
export function SearchField(props: Pick<FieldProps, 'label' | 'value' | 'onChange'>): ReactElement {
  return (
    <div className="ui-search">
      <Icon name="search" />
      <input
        type="search"
        value={props.value}
        aria-label={props.label}
        placeholder={props.label}
        autoComplete="off"
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      />
    </div>
  );
}

/** Chooses which part of a list is shown. A computer has that in the menu, so it is not there then. */
export function FilterSelect<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly { readonly value: Value; readonly label: string }[];
  readonly onChange: (value: Value) => void;
}): ReactElement {
  return (
    <select
      className="ui-input ui-filter"
      aria-label={props.label}
      value={props.value}
      onChange={(event) => {
        const chosen = props.options.find(({ value }) => value === event.target.value);
        if (chosen !== undefined) props.onChange(chosen.value);
      }}
    >
      {props.options.map(({ value, label }) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}

/** What stands above a list to look through it: how it is shown, a search, and a filter. */
export function ListTools({ children }: { readonly children: ReactNode }): ReactElement {
  return <div className="ui-list-tools">{children}</div>;
}

/**
 * Something small below a title or a button. With `said`, a screen reader reads out what changes in it. It
 * has to be there before the words are, so a screen always shows it then.
 */
export function SmallText(props: {
  readonly said?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <p className="ui-small" role={props.said === true ? 'status' : undefined}>
      {props.children}
    </p>
  );
}
