/** No longer than an address can be, so that a text made to hold this up does not. */
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"]{1,2000}/gi;

/**
 * The names of the servers that the links in a text lead to, each once, as a browser understands them. So a
 * name before an "@" is not taken for one, and letters that only look like others show as what they are.
 */
export function domainsIn(text: string): readonly string[] {
  const domains = new Set<string>();
  for (const [link] of text.matchAll(LINK)) {
    // What closes the sentence or the brackets around the link is not in it.
    const address = link.replace(/[.,;:!?'")\]}]{1,20}$/, '');
    const url = /^www\./i.test(address) ? `https://${address}` : address;
    if (URL.canParse(url)) domains.add(new URL(url).hostname);
  }
  return [...domains];
}
