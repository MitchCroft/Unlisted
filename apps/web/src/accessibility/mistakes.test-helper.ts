/** What axe finds on the page as it is now. Does not look yet. */
export function mistakes(of: 'page' | 'part' = 'page'): Promise<string[]> {
  return Promise.resolve(of === 'page' ? [] : []);
}
