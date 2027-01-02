import { vi } from 'vitest';

/** What the styles of a browser itself look at, apart from the name of an element and what it stands in. */
const LOOKED_AT = ['hidden', 'open', 'type', 'popover', 'dir', 'style'];

interface Kind {
  readonly id: number;
  style?: CSSStyleDeclaration;
}

/**
 * axe asks for the style of every element, and jsdom compares each one with all the rules that a browser
 * brings along. That is most of the time that a look takes. Without styles of ours in the page, two elements
 * have the same one if they and all that they stand in are of the same kind, so each kind is asked for once.
 */
const kinds = new Map<string, Kind>();

function kindOf(element: Element, known: Map<Element, Kind>): Kind {
  const before = known.get(element);
  if (before !== undefined) return before;
  const { parentElement, localName } = element;
  const around = parentElement === null ? -1 : kindOf(parentElement, known).id;
  const own = LOOKED_AT.map((name) => element.getAttribute(name));
  const key = JSON.stringify([around, localName, ...own]);
  const kind = kinds.get(key) ?? { id: kinds.size };
  kinds.set(key, kind);
  known.set(element, kind);
  return kind;
}

/** Keeps what was asked once. A style looks up again what it inherits, each time. */
function remembered(style: CSSStyleDeclaration): CSSStyleDeclaration {
  const values = new Map<string, string>();
  const valueOf = (name: string): string => {
    const value = values.get(name) ?? style.getPropertyValue(name);
    values.set(name, value);
    return value;
  };
  return new Proxy(style, {
    get: (_, name) =>
      name === 'getPropertyValue' ? valueOf : (Reflect.get(style, name, style) as unknown),
  });
}

/**
 * Has `getComputedStyle` answer faster until the function that it returns is called. The page may not change
 * before that.
 */
export function quickStyles(): () => void {
  // With styles in the page, an element can look different for any reason.
  if (document.styleSheets.length > 0) return () => undefined;
  const slow = window.getComputedStyle.bind(window);
  const known = new Map<Element, Kind>();
  const quick = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, part) => {
    if (typeof part === 'string') return slow(element, part);
    const kind = kindOf(element, known);
    kind.style ??= remembered(slow(element));
    return kind.style;
  });
  return () => {
    quick.mockRestore();
  };
}
