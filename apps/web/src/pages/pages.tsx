import { Fragment, useLayoutEffect, useState, type ReactElement } from 'react';
import { OpenPage, Question } from '../ui/index.js';
import { find, pathOfList, tidy, type AddressParts } from './address.js';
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
   * The last part of the address is open beside a list (`Columns`), so the focus goes to the title there.
   * The page stays as it is, with the list, if it begins with the same parts as that of the list. So give
   * whatever keeps something of its own beside the list a `key` made of the last part.
   */
  readonly beside?: boolean;
  /**
   * The page. It starts anew for each address, so nothing of one person can stay on the page of another.
   * It shows its `PageTitle` at once, also while the rest is loading, because the focus goes there.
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
  // Whoever leaves something unsaved behind gets a new page in any case, so that it is really gone.
  const page = `${String(here.dropped)} ${beside ? pathOfList(here.path) : tidy(here.path)}`;

  useLayoutEffect(() => {
    document.title = title;
  }, [title]);
  useLayoutEffect(() => {
    arrive(here, beside);
  }, [here, beside]);

  return (
    <OpenPage value={open}>
      <UnsavedForms value={unsaved}>
        <Fragment key={page}>
          {found === undefined ? <UnknownPage /> : found.screen.show(found.parts)}
        </Fragment>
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
