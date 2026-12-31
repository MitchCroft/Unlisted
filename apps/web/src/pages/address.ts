/** What stands in the parts of an address that have a name, such as `person` in `/people/:person`. */
export type AddressParts = Readonly<Record<string, string>>;

/** A part with a name takes only these. Ids and names of sections need no more, and no `%`, dot or slash. */
const PART = /^[\w-]{1,100}$/;

/**
 * The first of the screens that has this path, with what stands in the parts that have a name. Undefined
 * if none has it.
 */
export function find<Screen extends { readonly address: string }>(
  screens: readonly Screen[],
  path: string,
): { readonly screen: Screen; readonly parts: AddressParts } | undefined {
  const asked = tidy(path).split('/');
  for (const screen of screens) {
    const parts = partsOf(screen.address.split('/'), asked);
    if (parts !== undefined) return { screen, parts };
  }
  return undefined;
}

/** `/settings/` is the same page as `/settings`. */
export function tidy(path: string): string {
  return path.replace(/(?<=[^/])\/$/, '');
}

/** The path of the list that something is open beside: `/letters` for `/letters/one`. */
export function pathOfList(path: string): string {
  return tidy(path).replace(/\/[^/]*$/, '');
}

function partsOf(known: readonly string[], asked: readonly string[]): AddressParts | undefined {
  if (known.length !== asked.length) return undefined;
  const pairs = known.map((part, at) => [part, asked[at] ?? ''] as const);
  const named = pairs.filter(([part]) => part.startsWith(':'));
  const fits =
    named.every(([, text]) => PART.test(text)) &&
    pairs.every((pair) => named.includes(pair) || pair[0] === pair[1]);
  return fits ? Object.fromEntries(named.map(([part, text]) => [part.slice(1), text])) : undefined;
}

/**
 * The full address of a page of this app that a link leads to from `here`. Undefined if it leads anywhere
 * else: to another server, or to a script or a file that only looks like a page.
 */
export function withinApp(href: string, here: string): string | undefined {
  if (!URL.canParse(href, here)) return undefined;
  const { origin, protocol } = new URL(here);
  const url = new URL(href, here);
  if (url.origin !== origin || url.protocol !== protocol) return undefined;
  // Put together again, so that a name and password in the address are left out.
  return `${origin}${url.pathname}${url.search}${url.hash}`;
}
