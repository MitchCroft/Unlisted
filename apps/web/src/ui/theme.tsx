import { useCallback, useState, type ReactElement } from 'react';
import { Segments } from './choice.js';
import { texts } from './texts.js';

export type ThemeChoice = 'system' | 'light' | 'dark';

/** Where the choice is kept. For now that is the browser. Later the account can keep it too. */
export interface ThemeStore {
  read(): ThemeChoice;
  keep(choice: ThemeChoice): void;
}

/** `public/theme-start.js` reads the same name. */
const KEY = 'unlisted-theme';

/**
 * Keeps the choice in the browser. A browser can refuse that, for example in a private window. Then the
 * choice holds until the page is closed, and there is nothing that anybody would have to do about it.
 */
export class BrowserThemeStore implements ThemeStore {
  /** Asked each time, because a browser that keeps nothing already refuses to give the storage. */
  constructor(private readonly storage: () => Pick<Storage, 'getItem' | 'setItem'>) {}

  read(): ThemeChoice {
    try {
      const kept = this.storage().getItem(KEY);
      return kept === 'light' || kept === 'dark' ? kept : 'system';
    } catch {
      return 'system';
    }
  }

  keep(choice: ThemeChoice): void {
    try {
      this.storage().setItem(KEY, choice);
    } catch {
      // See above.
    }
  }
}

/** Puts the choice on the page. For `system` nothing is there, and the browser follows the system. */
function showTheme(root: HTMLElement, choice: ThemeChoice): void {
  if (choice === 'system') delete root.dataset['theme'];
  else root.dataset['theme'] = choice;
}

/** The choice, and a function that changes, shows and keeps it. `root` is the `html` element. */
export function useTheme(
  store: ThemeStore,
  root: HTMLElement,
): readonly [ThemeChoice, (choice: ThemeChoice) => void] {
  const [choice, setChoice] = useState(() => store.read());
  const choose = useCallback(
    (next: ThemeChoice) => {
      setChoice(next);
      showTheme(root, next);
      store.keep(next);
    },
    [store, root],
  );
  return [choice, choose];
}

export function ThemeSwitch(props: {
  readonly choice: ThemeChoice;
  readonly onChoose: (choice: ThemeChoice) => void;
}): ReactElement {
  return (
    <Segments
      question={texts.theme}
      value={props.choice}
      options={[
        { value: 'system', label: texts.themeSystem },
        { value: 'light', label: texts.themeLight },
        { value: 'dark', label: texts.themeDark },
      ]}
      onChange={props.onChoose}
    />
  );
}
