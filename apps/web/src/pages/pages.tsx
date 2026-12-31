import { useLayoutEffect, useState, type ReactElement } from 'react';
import { OpenPage, Question } from '../ui/index.js';
import { find, type AddressParts } from './address.js';
import { arrive } from './arrive.js';
import { texts } from './texts.js';
import { UnknownPage } from './unknown-page.js';
import { UnsavedForms } from './unsaved.js';
import { useAddress } from './use-address.js';

/** One screen, and the address that shows it. */
export interface Screen {
  /** Such as `/people/:person/letters`. A part with a colon takes letters, digits, `-` and `_`. */
  readonly address: string;
  /** For the tab of the browser, without the name of the app. */
  readonly title: string;
  /**
   * What the address adds is open beside a list (`Columns`), so the focus goes to the title there, and not
   * to the one of the list. The list stays where it is scrolled to, so give the `Columns` of another list
   * another `key`.
   */
  readonly beside?: boolean;
  /**
   * The page. Two screens that both begin with the same part, such as `Frame`, keep it as it is. Each
   * shows its `PageTitle` at once, also while the rest is loading, because the focus goes there.
   */
  readonly show: (parts: AddressParts) => ReactElement;
}

/** Shows the screen of the address in the browser. If two fit, the one that comes first. */
export function Pages({ screens }: { readonly screens: readonly Screen[] }): ReactElement {
  const [unsaved] = useState(() => new Set<string>());
  const { here, open, question } = useAddress(unsaved);
  const found = find(screens, here.path);
  const title = texts.tabTitle(found?.screen.title ?? texts.unknownTitle);
  const beside = found?.screen.beside === true;

  useLayoutEffect(() => {
    document.title = title;
  }, [title]);
  useLayoutEffect(() => {
    arrive(here, beside);
  }, [here, beside]);

  return (
    <OpenPage value={open}>
      <UnsavedForms value={unsaved}>
        {found === undefined ? <UnknownPage /> : found.screen.show(found.parts)}
        {question === undefined ? null : (
          <Question
            title={texts.leaveTitle}
            yes={texts.leaveYes}
            onYes={question.leave}
            onClose={question.stay}
          >
            <p>{texts.leaveText}</p>
          </Question>
        )}
      </UnsavedForms>
    </OpenPage>
  );
}
