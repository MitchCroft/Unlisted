export interface Headers {
  /** In file order. Names are in lower case, because Python ignores their case. */
  readonly fields: readonly { readonly name: string; readonly value: string }[];
  /** The text after the first empty line. */
  readonly body: string;
}

/**
 * Reads the `Name: value` lines of a METADATA or WHEEL file. Python also ends a line at a carriage
 * return and stops at the first line that is not a header, so a header part with control characters
 * or unexpected lines could mean something else to pip. It gives undefined, not a guess.
 */
export function parseHeaders(content: Buffer): Headers | undefined {
  const text = decode(content);
  if (text === undefined) return undefined;
  const split = text.indexOf('\n\n');
  const head = split === -1 ? text.replace(/\n$/, '') : text.slice(0, split);
  const body = split === -1 ? '' : text.slice(split + 2);
  // Control characters other than the line feed, and Unicode's own line separators.
  if (/[^\P{Cc}\n]|[\u2028\u2029]/u.test(head)) return undefined;

  const fields: { name: string; value: string }[] = [];
  for (const line of head.split('\n')) {
    const last = fields.at(-1);
    const header = /^([A-Za-z][A-Za-z0-9-]*): ?(.*)$/u.exec(line);
    if (line.startsWith(' ') && last !== undefined) {
      last.value += `\n${line}`;
    } else if (header?.[1] !== undefined && header[2] !== undefined) {
      fields.push({ name: header[1].toLowerCase(), value: header[2] });
    } else {
      return undefined;
    }
  }
  return { fields, body };
}

function decode(content: Buffer): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
  } catch {
    return undefined;
  }
}
