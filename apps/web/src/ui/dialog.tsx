import {
  useId,
  useLayoutEffect,
  useRef,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Button } from './button.js';
import { texts } from './texts.js';

export type QuestionProps = {
  /** The whole question, such as "Send 12 letters in Tess Example's name?" */
  readonly title: string;
  /** What happens then, and what cannot be undone. */
  readonly children: ReactNode;
  readonly wide?: boolean;
  /** Large buttons, for the question that matters most. */
  readonly big?: boolean;
  /** Somebody goes back: with the button, Escape, or a press beside the dialog. */
  readonly onClose: () => void;
} & (
  | {
      /** The button that does it, with what it does: "Send 12 letters", not "OK". */
      readonly yes: string;
      /** Called once, however often somebody presses, until the screen shows something new. */
      readonly onYes: () => void;
      /** What was asked for is still going on, so the button is off. Going back is still possible. */
      readonly busy?: boolean;
      /** The button that goes back, when "Go back" can be taken for what `yes` does. */
      readonly no?: string;
      /** Another answer that does something too. Going back does nothing. */
      readonly other?: { readonly label: string; readonly onPress: () => void };
    }
  | {
      readonly yes?: never;
      readonly onYes?: never;
      readonly busy?: never;
      readonly no?: never;
      readonly other?: never;
    }
);

/**
 * A dialog over the page. It is open while it is on the page. The browser keeps the focus in it, puts the
 * rest of the page out of reach, and gives the focus back at the end.
 */
export function Question(props: QuestionProps): ReactElement {
  const {
    title,
    children,
    wide = false,
    big = false,
    onClose,
    yes,
    onYes,
    busy = false,
    no = texts.goBack,
    other,
  } = props;
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pressedBeside = useRef(false);
  const pressedYes = useRef(false);

  useLayoutEffect(() => {
    const shown = dialog.current;
    if (shown === null) return;
    shown.showModal();
    // The question is read first, and no button is pressed by accident.
    heading.current?.focus();
    return () => {
      shown.close();
    };
  }, []);

  // After each new picture from the screen the button works again, unless it is off.
  useLayoutEffect(() => {
    pressedYes.current = false;
  });
  // A button that is switched off loses the focus, and the keys would do nothing.
  useLayoutEffect(() => {
    if (busy) heading.current?.focus();
  }, [busy]);

  const onPressYes = () => {
    if (pressedYes.current) return;
    pressedYes.current = true;
    onYes?.();
  };
  const onClick = (event: MouseEvent) => {
    // The inside fills the whole dialog, so only a press beside it is on the dialog itself.
    if (pressedBeside.current && event.target === dialog.current) onClose();
  };
  const size = big ? 'big' : 'normal';
  return (
    <dialog
      ref={dialog}
      className={wide ? 'ui-dialog ui-dialog-wide' : 'ui-dialog'}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        // A browser can close it without asking first. While developing, React also closes it once and opens
        // it again, and then it is still there.
        if (dialog.current?.open === false) onClose();
      }}
      onPointerDown={(event) => {
        pressedBeside.current = event.target === dialog.current;
      }}
      onClick={onClick}
    >
      <div>
        <h2 id={id} ref={heading} tabIndex={-1}>
          {title}
        </h2>
        {children}
        <div className="ui-buttons">
          {yes === undefined ? null : (
            <Button look="main" size={size} onClick={onPressYes} disabled={busy}>
              {yes}
            </Button>
          )}
          {other === undefined ? null : (
            <Button size={size} onClick={other.onPress} disabled={busy}>
              {other.label}
            </Button>
          )}
          <Button size={size} onClick={onClose}>
            {yes === undefined ? texts.close : no}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
