import { createContext, useContext, useId, useLayoutEffect } from 'react';

/** The forms on the page with something in them that is not saved. `Pages` gives it, and asks it. */
export const UnsavedForms = createContext<Set<string>>(new Set());

/**
 * For a screen with a form: while `unsaved` is true, nobody leaves the page without a question. The app
 * asks it before it shows another page, and the browser before it closes the tab or loads another address.
 *
 * After saving, a screen can say `false` and open the next page at once, one after the other.
 */
export function useUnsaved(unsaved: boolean): void {
  const forms = useContext(UnsavedForms);
  const form = useId();
  useLayoutEffect(() => {
    if (!unsaved) return;
    forms.add(form);
    letBrowserAsk(forms);
    return () => {
      forms.delete(form);
      letBrowserAsk(forms);
    };
  }, [forms, form, unsaved]);
}

/** Set only while it is needed, because a page with it can come back slower. */
function letBrowserAsk(forms: ReadonlySet<string>): void {
  // In this form it works in all browsers. Chrome and Edge before 119 ignore `preventDefault` here.
  window.onbeforeunload = forms.size > 0 ? () => true : null;
}
