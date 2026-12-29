import { describe, expect, it } from 'vitest';
import { parseHeaders } from './parse-headers.js';

describe('[upstream-upgrade] parseHeaders', () => {
  it('reads fields in order, with names in lower case, and the text below them', () => {
    expect(parseHeaders(Buffer.from('Name: a\nRequires-Dist: b\n c\n\nText: x\n\r'))).toEqual({
      fields: [
        { name: 'name', value: 'a' },
        { name: 'requires-dist', value: 'b\n c' },
      ],
      body: 'Text: x\n\r',
    });
  });

  it.each([
    ['a carriage return', 'Name: a\rRequires-Dist: b\n'],
    ['a vertical tab', 'Name: a\x0bRequires-Dist: b\n'],
    ['a file separator', 'Name: a\x1cRequires-Dist: b\n'],
    ['a next-line character', 'Name: a\u0085Requires-Dist: b\n'],
    ['a Unicode line separator', 'Name: a\u2028Requires-Dist: b\n'],
    ['a byte order mark', '\ufeffName: a\n'],
    ['a line that is not a header', 'Name: a\nexample\nRequires-Dist: b\n'],
    ['a continued line before any field', ' Name: a\n'],
    ['no fields', ''],
    ['an empty first line', '\nName: a\n'],
  ])('refuses headers with %s', (_problem, text) => {
    expect(parseHeaders(Buffer.from(text))).toBeUndefined();
  });

  it('refuses bytes that are not UTF-8', () => {
    expect(parseHeaders(Buffer.from('Name: a\xff\n', 'latin1'))).toBeUndefined();
  });
});
