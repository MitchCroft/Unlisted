/**
 * Reads the issue numbers listed under the "Depends on" heading of an issue body.
 * Text outside that section is ignored, and so is anything that is not a plain `#<number>`.
 */
export function parseDependencies(body: string): readonly number[] {
  const numbers = new Set<number>();
  let inSection = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^###\s+Depends on\s*$/i.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && (/^###\s/.test(line) || /^---\s*$/.test(line))) {
      break;
    }
    if (inSection) {
      for (const match of line.matchAll(/(?<![\w#])#(\d+)\b/g)) {
        const digits = match[1];
        if (digits !== undefined) {
          numbers.add(Number(digits));
        }
      }
    }
  }
  return [...numbers].sort((a, b) => a - b);
}
