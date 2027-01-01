/** Where the links in a text lead. */
export interface LinkDomains {
  readonly domains: readonly string[];
  /** There is a link more of which nobody can tell for certain where it leads. */
  readonly hasUncertain: boolean;
}

/** Where a link can begin, and where the name of its server would be. */
const START = /\b(?:https?:[/\\]{2,}|(?=www\.))/gi;
/** No longer than an address can be, so that a text made to hold this up does not. */
const LONGEST = 2000;
/** A second link can follow one of these at once. Anywhere else it is a part of the first. */
const BETWEEN = /[|,;(){}[\]\u00ab\u00bb\u2018-\u201f\u2039\u203a]/;
/** What the name of a server is made of, with its port. Browsers also take other letters than ours. */
const NAME = /^[\p{L}\p{M}\p{Nd}._:%-]*/u;
const WITH_NUMBERS = /^\[[\da-f:.]{2,50}\](?::\d{1,5})?$/i;
/** What closes an address in a text. A browser does not leave out a sign that is not one of these. */
const CLOSES = /^[\p{P}|^`$+=~]/u;
/** With these no name of a server goes on, in any browser. */
const NEVER_IN_NAME = /^[|^[\]]/;
/** What could make another server of what follows the address. */
const GOES_ON = /[.\u3002%]/;
const HAS_LETTER = /[\p{L}\p{N}]/u;

/**
 * The names of the servers that the links in a text lead to, each once, as a browser understands them. So a
 * name before an "@" is not taken for one, and letters that only look like others show as what they are.
 * Where a person and a browser could take different parts for the name, it is not among them.
 */
export function domainsIn(text: string): LinkDomains {
  const domains = new Set<string>();
  let hasUncertain = false;
  let end = 0;
  for (const match of text.matchAll(START)) {
    const from = match.index + match[0].length;
    if (match.index < end && !BETWEEN.test(text.charAt(match.index - 1))) continue;
    const [link = ''] = /^[^\s<>"]*/.exec(text.slice(from, from + LONGEST)) ?? [];
    end = from + link.length;
    const [place = ''] = /^[^/?#\\]*/.exec(link) ?? [];
    if (!HAS_LETTER.test(match[0] === '' ? place.slice('www.'.length) : place)) continue;
    const domain = domainOf(place);
    if (domain === undefined) hasUncertain = true;
    else domains.add(domain);
  }
  return { domains: [...domains], hasUncertain };
}

/** From what stands between the "//" and the path. Undefined if nobody can tell. */
function domainOf(place: string): string | undefined {
  const at = place.lastIndexOf('@');
  // Before the "@" stands a name to sign in with, or an address that ended before another thing began.
  if (at >= 0 && !/^[\w.:%!$&+=~@-]*$/.test(place.slice(0, at))) return undefined;
  const server = place.slice(at + 1);
  if (WITH_NUMBERS.test(server)) return hostnameOf(server);
  const name = (NAME.exec(server)?.[0] ?? '').replace(/[._:-]{1,20}$/, '');
  const after = server.slice(name.length);
  return canEndBefore(after) ? hostnameOf(name) : undefined;
}

function canEndBefore(after: string): boolean {
  if (after === '') return true;
  if (!CLOSES.test(after)) return false;
  const signs = after.normalize('NFKC').split(/[\p{L}\p{N}]+/u);
  // The last of them stand at the end, where they only close a sentence.
  return NEVER_IN_NAME.test(after) || !signs.slice(0, -1).some((each) => GOES_ON.test(each));
}

const hostnameOf = (server: string): string | undefined => {
  const url = `https://${server}`;
  return URL.canParse(url) ? new URL(url).hostname : undefined;
};
