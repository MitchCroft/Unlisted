import { createContext, useContext } from 'react';

/** How deep the title of this part of the page is. A page has one main heading, which is level 1. */
export const TitleLevel = createContext<1 | 2>(1);

export function useHeadings(): { readonly Title: 'h1' | 'h2'; readonly Section: 'h2' | 'h3' } {
  return useContext(TitleLevel) === 1
    ? { Title: 'h1', Section: 'h2' }
    : { Title: 'h2', Section: 'h3' };
}
