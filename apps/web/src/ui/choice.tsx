import { useId, type ReactElement, type ReactNode } from 'react';
import { Hint } from './hint.js';
import { Icon, type IconName } from './icon.js';
import { ErrorText, describe, type FieldError } from './field.js';

interface Answer<Value extends string> {
  readonly value: Value;
  readonly label: string;
  /** Only in `Segments`. */
  readonly icon?: IconName;
  /** Only in `Choices`: it cannot be chosen now. The screen says why. */
  readonly disabled?: boolean;
}

interface QuestionProps<Value extends string, Option extends Answer<Value>> {
  /** What is asked. For `Choices` it is only read out, because a heading above usually says it. */
  readonly question: string;
  readonly value: Value | undefined;
  readonly options: readonly Option[];
  readonly onChange: (value: Value) => void;
}

/** A few answers of which one holds, each with an explanation where it needs one. */
export function Choices<Value extends string>(
  props: QuestionProps<
    Value,
    Answer<Value> & {
      readonly small?: string;
      /** What belongs to this answer, such as a field. It is there while the answer is chosen. */
      readonly more?: ReactNode;
    }
  >,
): ReactElement {
  const id = useId();
  return (
    <div className="ui-choices" role="radiogroup" aria-label={props.question}>
      {props.options.map(({ value, label, small, more, disabled }) => (
        <div key={value}>
          <Tick
            id={`${id}-${value}`}
            type="radio"
            name={id}
            label={label}
            small={small}
            disabled={disabled}
            checked={value === props.value}
            onChange={() => {
              props.onChange(value);
            }}
          />
          {more !== undefined && value === props.value ? (
            <div className="ui-choice-more">{more}</div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** Two to four short answers in a row, such as "All" and "Unread". */
export function Segments<Value extends string>(
  props: QuestionProps<Value, Answer<Value>>,
): ReactElement {
  const id = useId();
  return (
    <div className="ui-segments" role="radiogroup" aria-label={props.question}>
      {props.options.map(({ value, label, icon }) => (
        <label key={value}>
          <input
            type="radio"
            name={id}
            checked={value === props.value}
            onChange={() => {
              props.onChange(value);
            }}
          />
          {icon === undefined ? null : <Icon name={icon} />}
          <span>{label}</span>
        </label>
      ))}
    </div>
  );
}

interface TickProps {
  readonly label: string;
  readonly small?: string | undefined;
  readonly checked: boolean;
  readonly disabled?: boolean | undefined;
  readonly error?: FieldError | undefined;
  readonly onChange: (checked: boolean) => void;
}

/** Several things of which each can be ticked. `label` says what a tick means, for a screen reader. */
export function CheckboxList(props: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="ui-choices" role="group" aria-label={props.label}>
      {props.children}
    </div>
  );
}

export function Checkbox(
  props: TickProps & {
    readonly hint?: string;
    /** For a yes that matters. */
    readonly strong?: boolean;
    /** What belongs to it, such as another answer. */
    readonly more?: ReactNode;
  },
): ReactElement {
  const { hint, strong = false, more, ...tick } = props;
  const id = useId();
  return (
    <div className={strong ? 'ui-tick-strong' : undefined}>
      <Tick
        {...tick}
        id={id}
        type="checkbox"
        after={hint === undefined ? null : <Hint label="" about={props.label} text={hint} />}
      />
      {more === undefined ? null : <div className="ui-choice-more">{more}</div>}
    </div>
  );
}

/** For something that is on or off from the moment it is pressed. In a form, use `Checkbox`. */
export function Switch(props: Omit<TickProps, 'error'>): ReactElement {
  return <Tick {...props} id={useId()} type="checkbox" isSwitch />;
}

function Tick(
  props: TickProps & {
    readonly id: string;
    readonly type: 'radio' | 'checkbox';
    readonly name?: string;
    readonly isSwitch?: boolean;
    readonly after?: ReactNode;
  },
): ReactElement {
  const { id, type, name, label, small, checked, error, isSwitch = false } = props;
  return (
    <>
      <div className={isSwitch ? 'ui-tick ui-switch' : 'ui-tick'}>
        <input
          {...describe(id, error, small)}
          id={id}
          type={type}
          name={name}
          role={isSwitch ? 'switch' : undefined}
          checked={checked}
          disabled={props.disabled}
          onChange={(event) => {
            props.onChange(event.target.checked);
          }}
        />
        <div>
          <label htmlFor={id}>{label}</label>
          {props.after}
        </div>
        {small === undefined ? null : <small id={`${id}-below`}>{small}</small>}
      </div>
      {error === undefined ? null : <ErrorText id={`${id}-error`} error={error} />}
    </>
  );
}
