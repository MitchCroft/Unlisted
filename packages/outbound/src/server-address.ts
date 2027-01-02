const LONGEST_ADDRESS = 300;

/**
 * The address of a server that somebody typed, in the one way in which the app stores and compares it: scheme,
 * name and port. Undefined for everything else, also when a path, a question or a password comes with it.
 *
 * An odd way to write an IP address, such as `127.1`, becomes the plain one, which is what is looked at later.
 */
export function readServerAddress(typed: string): string | undefined {
  const text = typed.trim();
  if (text.length > LONGEST_ADDRESS || !/^https?:\/\/[^\s/?#@\\]+\/?$/i.test(text))
    return undefined;
  return URL.canParse(text) ? new URL(text).origin : undefined;
}
