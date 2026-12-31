import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AppLink } from './app-link.js';
import { texts } from './texts.js';

interface HintTexts {
  /** One or two sentences. Never a warning, an error, or anything that a person needs to go on. */
  readonly text: string;
  /** The address of the part of the guide that says more. */
  readonly learnMore?: string;
}

export type HintProps = HintTexts &
  (
    | { readonly label: string; readonly about?: string }
    /** What the hint is about, in words, where the label is more than a text. */
    | { readonly label: ReactNode; readonly about: string }
  );

/** The mouse opens a hint a little later than it comes, and gets time to go from the mark to the text. */
const OPENS_AFTER = 180;
const CLOSES_AFTER = 260;

/** Only one hint is open at a time, on the whole page. */
let closeTheOpenOne: (() => void) | undefined;

/**
 * A label with a small mark that opens an explanation: with the mouse, the keyboard or a tap. Escape closes
 * it. A screen reader reads it with the mark, also while it is closed.
 */
export function Hint({ label, about, text, learnMore }: HintProps): ReactElement {
  const id = useId();
  const [open, setOpen] = useState(false);
  /** Somebody pressed the mark, so it stays when the mouse goes away. */
  const pressed = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const whole = useRef<HTMLSpanElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const what = about ?? (typeof label === 'string' ? label : '');

  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    pressed.current = false;
    setOpen(false);
  }, []);
  const show = () => {
    window.clearTimeout(timer.current);
    setOpen(true);
  };
  const later = (then: () => void, delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(then, delay);
  };
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const shown = bubble.current;
    if (!open || shown === null) return;
    closeTheOpenOne?.();
    closeTheOpenOne = close;
    shown.showPopover();
    const place = () => {
      if (mark.current !== null && !putBeside(shown, mark.current)) close();
    };
    place();

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Otherwise Escape would close the dialog around it too.
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof Node) || whole.current?.contains(event.target) !== true)
        close();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      if (closeTheOpenOne === close) closeTheOpenOne = undefined;
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      shown.hidePopover();
    };
  }, [open, close]);

  const onPress = () => {
    if (pressed.current) close();
    else {
      show();
      pressed.current = true;
    }
  };
  const onEnter = (event: PointerEvent) => {
    if (event.pointerType === 'mouse') later(show, OPENS_AFTER);
  };
  const onLeave = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && !pressed.current) later(close, CLOSES_AFTER);
  };
  const onFocus = (event: FocusEvent) => {
    // Not after a click or a tap: that opens and closes it by itself.
    if (event.target.matches('.ui-hint-mark:focus-visible')) show();
  };
  const onBlur = (event: FocusEvent) => {
    if (event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget)) close();
  };

  return (
    <span
      className="ui-hint"
      ref={whole}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      {label}
      <button
        type="button"
        className="ui-hint-mark"
        aria-label={texts.moreAbout(what)}
        aria-expanded={open}
        aria-controls={`${id}-bubble`}
        aria-describedby={`${id}-text`}
        onClick={onPress}
      >
        <span ref={mark} aria-hidden="true">
          ?
        </span>
      </button>
      <span className="ui-hint-bubble" id={`${id}-bubble`} ref={bubble} popover="manual">
        <span id={`${id}-text`}>{text}</span>
        {learnMore === undefined ? null : (
          <>
            {' '}
            <AppLink href={learnMore} outside aria-label={texts.learnMoreAbout(what)}>
              {texts.learnMore}
            </AppLink>
          </>
        )}
      </span>
    </span>
  );
}

/**
 * Puts the text above the mark, so that the field below stays in sight, or below it where there is no room.
 * Says no when the mark itself is out of sight. The browser allows this under the content security policy,
 * which refuses only styles that are written into the page.
 */
function putBeside(bubble: HTMLElement, mark: HTMLElement): boolean {
  const edge = 12;
  const at = mark.getBoundingClientRect();
  if (at.bottom < 0 || at.top > window.innerHeight) return false;
  const { width, height } = bubble.getBoundingClientRect();
  const above = at.top - height - 7;
  const furthest = document.documentElement.clientWidth - width - edge;
  bubble.style.left = `${String(Math.max(edge, Math.min(at.left - 16, furthest)))}px`;
  bubble.style.top = `${String(above < 6 ? at.bottom + 7 : above)}px`;
  return true;
}
