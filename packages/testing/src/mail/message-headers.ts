/** The header block including the blank line that ends it, and the text after it. */
export function splitMessage(raw: string): { header: string; text: string } {
  const blankLine = raw.indexOf('\r\n\r\n');
  if (blankLine < 0) return { header: raw, text: '' };
  return { header: raw.slice(0, blankLine + 4), text: raw.slice(blankLine + 4) };
}

/** Every header field as written, with its continuation lines. */
export function headerFields(raw: string): { name: string; field: string }[] {
  const { header } = splitMessage(raw);
  return header
    .split(/\r\n(?![ \t])/)
    .filter((field) => field.includes(':'))
    .map((field) => ({ name: field.slice(0, field.indexOf(':')).trim().toLowerCase(), field }));
}

/** The unfolded and decoded values of one header, as a person would read them. */
export function headerValues(raw: string, name: string): string[] {
  return headerFields(raw)
    .filter((entry) => entry.name === name.toLowerCase())
    .map((entry) =>
      decodeWords(
        entry.field
          .slice(entry.field.indexOf(':') + 1)
          .replaceAll('\r\n', '')
          .trim(),
      ),
    );
}

/** Decodes RFC 2047 encoded words, for example `=?utf-8?q?L=C3=B6schung?=`. */
function decodeWords(value: string): string {
  return value
    .replace(/(\?=)\s+(?==\?)/g, '$1')
    .replace(
      /=\?([^?*]+)(?:\*[^?]*)?\?([bq])\?([^?]*)\?=/gi,
      (word, charset: string, encoding: string, text: string) => {
        const bytes =
          encoding.toLowerCase() === 'b'
            ? Buffer.from(text, 'base64')
            : Buffer.from(
                text
                  .replaceAll('_', ' ')
                  .replace(/=([0-9a-f]{2})/gi, (_match, hex: string) =>
                    String.fromCharCode(parseInt(hex, 16)),
                  ),
                'latin1',
              );
        try {
          return new TextDecoder(charset).decode(bytes);
        } catch {
          return word;
        }
      },
    );
}
